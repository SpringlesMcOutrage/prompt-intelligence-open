import OpenAI from 'openai'
import { prisma } from '../db/prisma'

let openaiClient: OpenAI | null = null
function getOpenAI(): OpenAI {
  if (!openaiClient) openaiClient = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  return openaiClient
}

async function getCRMContext(tenantId: string): Promise<string> {
  const [contacts, companies, deals, activities, notes] = await Promise.all([
    prisma.contact.findMany({
      where: { tenantId, isDeleted: false },
      take: 50,
      orderBy: { lastActivityAt: 'desc' },
      select: {
        firstName: true, lastName: true, email: true, jobTitle: true,
        lifecycleStage: true, lastContactedAt: true, lastActivityAt: true, score: true,
        company: { select: { name: true } },
      },
    }),
    prisma.company.findMany({
      where: { tenantId, isDeleted: false },
      take: 30,
      select: { name: true, industry: true, country: true, revenue: true, size: true },
    }),
    prisma.deal.findMany({
      where: { tenantId, isDeleted: false },
      take: 40,
      orderBy: { updatedAt: 'desc' },
      select: {
        title: true, stage: true, pipeline: true, value: true, priority: true,
        probability: true, expectedCloseAt: true, lastActivityAt: true,
        isWon: true, isLost: true, forecastCategory: true, daysInStage: true,
        company: { select: { name: true } },
      },
    }),
    prisma.activity.findMany({
      where: { tenantId, isDeleted: false },
      take: 40,
      orderBy: { occurredAt: 'desc' },
      select: {
        type: true, subject: true, outcome: true, duration: true, occurredAt: true,
        deal: { select: { title: true } },
        contact: { select: { firstName: true, lastName: true } },
      },
    }),
    prisma.note.findMany({
      where: { tenantId, isDeleted: false },
      take: 25,
      orderBy: { createdAt: 'desc' },
      select: {
        body: true, createdAt: true,
        deal: { select: { title: true } },
        contact: { select: { firstName: true, lastName: true } },
      },
    }),
  ])

  const fmt = (d: Date | null | undefined) => d ? new Date(d).toDateString() : 'never'

  const contactsText = contacts.map(c =>
    `- ${c.firstName || ''} ${c.lastName || ''} | ${c.jobTitle || '?'} @ ${c.company?.name || '?'} | ${c.lifecycleStage || 'unknown'} | last contact: ${fmt(c.lastContactedAt)} | score: ${c.score ?? 0}`
  ).join('\n')

  const companiesText = companies.map(c =>
    `- ${c.name} | ${c.industry || '?'} | ${c.country || '?'} | size: ${c.size || '?'} | revenue: ${c.revenue ?? '?'}`
  ).join('\n')

  const dealsText = deals.map(d =>
    `- ${d.title} | stage: ${d.stage} | $${d.value ?? 0} | ${d.priority || 'normal'} priority | close: ${fmt(d.expectedCloseAt)} | days in stage: ${d.daysInStage ?? '?'} | ${d.isWon ? 'WON' : d.isLost ? 'LOST' : 'open'} | company: ${d.company?.name || '?'}`
  ).join('\n')

  const activitiesText = activities.map(a =>
    `- [${a.type}] ${a.subject || '—'} | ${fmt(a.occurredAt)} | deal: ${a.deal?.title || '?'} | contact: ${a.contact ? `${a.contact.firstName} ${a.contact.lastName}` : '?'}${a.outcome ? ` | outcome: ${a.outcome}` : ''}`
  ).join('\n')

  const notesText = notes.map(n =>
    `- [${fmt(n.createdAt)}] ${n.body.slice(0, 120)} | deal: ${n.deal?.title || '?'}`
  ).join('\n')

  return `
CONTACTS (${contacts.length}):
${contactsText || 'none'}

COMPANIES (${companies.length}):
${companiesText || 'none'}

DEALS (${deals.length}):
${dealsText || 'none'}

RECENT ACTIVITIES (${activities.length}):
${activitiesText || 'none'}

RECENT NOTES (${notes.length}):
${notesText || 'none'}
`.trim()
}

async function getUserContext(userId: string): Promise<string> {
  const ctx = await prisma.userContext.findUnique({ where: { userId } })
  return ctx?.summary || ''
}

async function updateUserContext(tenantId: string, userId: string, userMsg: string, aiMsg: string) {
  try {
    const current = await getUserContext(userId)
    const response = await getOpenAI().chat.completions.create({
      model: 'gpt-4o-mini',
      max_tokens: 300,
      messages: [
        {
          role: 'system',
          content: `You maintain a concise memory profile (max 400 chars) about a sales professional.
Update it based on new interactions. Capture: focus areas, recurring concerns, preferred deal types, pipeline priorities.
Return ONLY the updated profile text, nothing else.`,
        },
        {
          role: 'user',
          content: `Current profile:\n${current || '(empty)'}\n\nNew interaction:\nUser: ${userMsg}\nAI: ${aiMsg.slice(0, 500)}\n\nUpdated profile:`,
        },
      ],
    })
    const newSummary = response.choices[0].message.content?.trim() || current
    await prisma.userContext.upsert({
      where: { userId },
      create: { tenantId, userId, summary: newSummary },
      update: { summary: newSummary },
    })
  } catch (err) {
    console.error('UserContext update failed:', err)
  }
}

function classifyIntent(prompt: string): 'simple' | 'analysis' {
  const analysisKws = ['why', 'analyze', 'compare', 'suggest', 'recommend', 'pattern', 'trend', 'risk', 'opportunity', 'strategy']
  return analysisKws.some(k => prompt.toLowerCase().includes(k)) ? 'analysis' : 'simple'
}

const cache = new Map<string, { result: string; ts: number }>()
const CACHE_TTL = 10 * 60 * 1000

function getCached(key: string) {
  const e = cache.get(key)
  if (!e || Date.now() - e.ts > CACHE_TTL) { cache.delete(key); return null }
  return e.result
}
function setCache(key: string, result: string) {
  cache.set(key, { result, ts: Date.now() })
}

export async function runChatQuery(
  tenantId: string,
  userId: string,
  conversationId: string,
  userMessage: string
): Promise<{ answer: string; tokensIn: number; tokensOut: number; latencyMs: number; model: string }> {
  const startedAt = Date.now()

  const history = await prisma.chatMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: 'asc' },
    take: 12,
    select: { role: true, content: true },
  })

  const [crmContext, userContextSummary] = await Promise.all([
    getCRMContext(tenantId),
    getUserContext(userId),
  ])

  const intent = classifyIntent(userMessage)
  const model = intent === 'analysis' ? 'gpt-4o' : 'gpt-4o-mini'

  const systemPrompt = `You are an AI sales analyst with full access to this team's real CRM data.
Be direct, actionable, and always reference specific records from the data when relevant.
Format responses clearly — use bullet points for lists.
Build naturally on the conversation history.
${userContextSummary ? `\nWHAT I KNOW ABOUT YOU:\n${userContextSummary}` : ''}

CRM DATA (${new Date().toDateString()}):
${crmContext}`

  const messages: OpenAI.ChatCompletionMessageParam[] = [
    { role: 'system', content: systemPrompt },
    ...history.map(m => ({ role: m.role as 'user' | 'assistant', content: m.content })),
    { role: 'user', content: userMessage },
  ]

  const response = await getOpenAI().chat.completions.create({ model, max_tokens: 1024, messages })

  const answer = response.choices[0].message.content || ''
  const tokensIn = response.usage?.prompt_tokens || 0
  const tokensOut = response.usage?.completion_tokens || 0
  const latencyMs = Date.now() - startedAt

  await prisma.chatMessage.createMany({
    data: [
      { conversationId, role: 'user', content: userMessage },
      { conversationId, role: 'assistant', content: answer, model, tokensIn, tokensOut, latencyMs },
    ],
  })

  if (history.length === 0) {
    const title = userMessage.slice(0, 48) + (userMessage.length > 48 ? '…' : '')
    await prisma.conversation.update({ where: { id: conversationId }, data: { title } })
  } else {
    await prisma.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } })
  }

  updateUserContext(tenantId, userId, userMessage, answer).catch(() => {})

  return { answer, tokensIn, tokensOut, latencyMs, model }
}

export async function runQuery(tenantId: string, userId: string | null, prompt: string) {
  const startedAt = Date.now()
  const cacheKey = `${tenantId}:${prompt.toLowerCase().trim()}`
  const cached = getCached(cacheKey)
  if (cached) {
    const queryId = await logQuery(tenantId, userId, prompt, 'simple', 'cache', 0, 0, Date.now() - startedAt, true)
    return { result: cached, cacheHit: true, queryId }
  }

  const [context, userSummary] = await Promise.all([
    getCRMContext(tenantId),
    userId ? getUserContext(userId) : Promise.resolve(''),
  ])
  const intent = classifyIntent(prompt)
  const model = intent === 'analysis' ? 'gpt-4o' : 'gpt-4o-mini'

  const systemPrompt = `You are an AI sales analyst. You have access to real CRM data for this sales team.
Answer questions clearly and concisely. Always reference specific contacts, companies, or deals from the data.
If you cannot find enough data to answer confidently, say so clearly instead of guessing.
Format your response in plain text. Be direct and actionable.
${userSummary ? `\nWHAT I KNOW ABOUT YOU:\n${userSummary}` : ''}

CRM DATA:
${context}

Today's date: ${new Date().toDateString()}`

  const response = await getOpenAI().chat.completions.create({
    model, max_tokens: 1024,
    messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }],
  })

  const result = response.choices[0].message.content || ''
  const tokensIn = response.usage?.prompt_tokens || 0
  const tokensOut = response.usage?.completion_tokens || 0
  const latency = Date.now() - startedAt

  setCache(cacheKey, result)
  const queryId = await logQuery(tenantId, userId, prompt, intent, model, tokensIn, tokensOut, latency, false)
  return { result, cacheHit: false, intent, model, tokensIn, tokensOut, latencyMs: latency, queryId }
}

async function logQuery(
  tenantId: string, userId: string | null, prompt: string, intent: string,
  modelUsed: string, tokensIn: number, tokensOut: number, latencyMs: number, cacheHit: boolean
): Promise<string> {
  const log = await prisma.queryLog.create({
    data: { tenantId, userId, prompt, intent, modelUsed, tokensIn, tokensOut, latencyMs, cacheHit },
  })
  return log.id
}
