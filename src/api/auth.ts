import { Router, Request, Response } from 'express'
import axios from 'axios'
import { prisma } from '../db/prisma'
import { calculateHealthScore } from '../crm/health'
import { requireAuth } from '../middleware/auth'
import crypto from 'crypto'

const router = Router()

const HUBSPOT_AUTH_URL = 'https://app.hubspot.com/oauth/authorize'
const HUBSPOT_TOKEN_URL = 'https://api.hubapi.com/oauth/v1/token'

const PIPEDRIVE_AUTH_URL = 'https://oauth.pipedrive.com/oauth/authorize'
const PIPEDRIVE_TOKEN_URL = 'https://oauth.pipedrive.com/oauth/token'

const SALESFORCE_AUTH_URL = 'https://login.salesforce.com/services/oauth2/authorize'
const SALESFORCE_TOKEN_URL = 'https://login.salesforce.com/services/oauth2/token'

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'


const codeVerifiers = new Map<string, string>()

router.get('/hubspot', (req: Request, res: Response) => {
  const { tenantId } = req.query
  const params = new URLSearchParams({
    client_id: process.env.HUBSPOT_CLIENT_ID!,
    redirect_uri: process.env.HUBSPOT_REDIRECT_URI!,
    scope: [
      'crm.objects.deals.read',
      'crm.objects.contacts.read',
      'crm.objects.companies.read',
      'crm.schemas.deals.read',
      'crm.schemas.contacts.read',
      'crm.objects.owners.read',
      'sales-email-read',
      'timeline',
      'oauth',
    ].join(' '),
    state: tenantId as string || '',
  })
  res.redirect(`${HUBSPOT_AUTH_URL}?${params.toString()}`)
})

router.get('/hubspot/callback', async (req: Request, res: Response) => {
  const { code, state } = req.query
  const tenantId = state as string

  if (!code) {
    res.status(400).json({ error: 'No code provided' })
    return
  }

  try {
    const tokenRes = await axios.post(
      HUBSPOT_TOKEN_URL,
      new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: process.env.HUBSPOT_CLIENT_ID!,
        client_secret: process.env.HUBSPOT_CLIENT_SECRET!,
        redirect_uri: process.env.HUBSPOT_REDIRECT_URI!,
        code: code as string,
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    )

    const { access_token, refresh_token, expires_in } = tokenRes.data
    const infoRes = await axios.get('https://api.hubapi.com/oauth/v1/access-tokens/' + access_token)
    const portalId = String(infoRes.data.hub_id)

    if (!tenantId) {
      res.status(400).json({ error: 'No tenantId provided' })
      return
    }
    const finalTenantId = tenantId

    await prisma.integration.upsert({
      where: { id: portalId },
      update: {
        accessToken: access_token,
        refreshToken: refresh_token,
        tokenExpiry: new Date(Date.now() + expires_in * 1000),
        isActive: true,
      },
      create: {
        id: portalId,
        tenantId: finalTenantId,
        provider: 'hubspot',
        portalId,
        accessToken: access_token,
        refreshToken: refresh_token,
        tokenExpiry: new Date(Date.now() + expires_in * 1000),
      }
    })

    const { fullSync } = await import('../crm/hubspot/sync')
    fullSync(finalTenantId).catch(console.error)

    res.redirect('/app?connected=true')
  } catch (err: any) {
    console.error('HubSpot OAuth error:', err.response?.data || err.message)
    res.status(500).json({ error: 'OAuth failed' })
  }
})

import { fullSync } from '../crm/hubspot/sync'

router.post('/hubspot/sync', async (req: Request, res: Response) => {
  const { tenantId } = req.body
  if (!tenantId) {
    res.status(400).json({ error: 'tenantId required' })
    return
  }
  try {
    await fullSync(tenantId)
    res.json({ success: true })
  } catch (err: any) {
    console.error(err)
    res.status(500).json({ error: err.message })
  }
})

import { runQuery, runChatQuery } from '../ai/query'

router.post('/query', requireAuth, async (req: Request, res: Response) => {
  const { tenantId, prompt } = req.body
  if (!tenantId || !prompt) { res.status(400).json({ error: 'tenantId and prompt required' }); return }
  try {
    const result = await runQuery(tenantId, req.user!.id, prompt)
    res.json(result)
  } catch (err: any) { console.error(err); res.status(500).json({ error: err.message }) }
})

router.post('/feedback', async (req: Request, res: Response) => {
  const { queryId, feedback } = req.body
  if (!queryId || !feedback) { res.status(400).json({ error: 'queryId and feedback required' }); return }
  try {
    await prisma.queryLog.update({ where: { id: queryId }, data: { feedback } })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.get('/chat/conversations', requireAuth, async (req: Request, res: Response) => {
  try {
    const conversations = await prisma.conversation.findMany({
      where: { tenantId: req.user!.tenantId },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, title: true, createdAt: true, updatedAt: true },
    })
    res.json(conversations)
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.post('/chat/conversations', requireAuth, async (req: Request, res: Response) => {
  try {
    const conv = await prisma.conversation.create({
      data: { tenantId: req.user!.tenantId, userId: req.user!.id, title: 'New Chat' },
    })
    res.json(conv)
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.get('/chat/conversations/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id)
    const conv = await prisma.conversation.findFirst({
      where: { id, tenantId: req.user!.tenantId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    })
    if (!conv) { res.status(404).json({ error: 'Not found' }); return }
    res.json(conv)
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.delete('/chat/conversations/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id)
    await prisma.conversation.deleteMany({ where: { id, tenantId: req.user!.tenantId } })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.post('/chat/message', requireAuth, async (req: Request, res: Response) => {
  const { conversationId, message } = req.body
  if (!conversationId || !message?.trim()) {
    res.status(400).json({ error: 'conversationId and message required' }); return
  }
  try {
    const result = await runChatQuery(req.user!.tenantId, req.user!.id, conversationId, message.trim())
    res.json(result)
  } catch (err: any) { console.error(err); res.status(500).json({ error: err.message }) }
})

router.get('/health-score', requireAuth, async (req: Request, res: Response) => {
  try {
    const score = await calculateHealthScore(req.user!.tenantId)
    res.json(score)
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})
router.get('/contacts', requireAuth, async (req: Request, res: Response) => {
  const showDeleted = req.query.showDeleted === 'true'
  const where: any = { tenantId: req.user!.tenantId }
  if (!showDeleted) where.isDeleted = false
  const contacts = await prisma.contact.findMany({
    where,
    include: {
      company: { select: { name: true } },
      activities: { select: { occurredAt: true }, orderBy: { occurredAt: 'desc' }, take: 1 }
    },
    orderBy: { lastActivityAt: 'desc' },
    take: 200
  })
  res.json(contacts)
})

router.post('/contacts', requireAuth, async (req: Request, res: Response) => {
  const { firstName, lastName, email, phone, jobTitle, department, companyId, linkedinUrl, lifecycleStage, leadSource, tags } = req.body
  try {
    const contact = await prisma.contact.create({
      data: {
        tenantId: req.user!.tenantId,
        crmSource: 'native',
        crmId: `native_${Date.now()}`,
        firstName: firstName || null,
        lastName: lastName || null,
        email: email || null,
        phone: phone || null,
        jobTitle: jobTitle || null,
        department: department || null,
        companyId: companyId || null,
        linkedinUrl: linkedinUrl || null,
        lifecycleStage: lifecycleStage || null,
        leadSource: leadSource || null,
        tags: tags || [],
        ownerId: req.user!.id,
      }
    })
    res.json(contact)
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.put('/contacts/:id', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  const { firstName, lastName, email, phone, jobTitle, department, companyId, linkedinUrl, lifecycleStage, leadSource, tags } = req.body
  try {
    const contact = await prisma.contact.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: {
        firstName: firstName ?? undefined,
        lastName: lastName ?? undefined,
        email: email ?? undefined,
        phone: phone ?? undefined,
        jobTitle: jobTitle ?? undefined,
        department: department ?? undefined,
        companyId: companyId ?? undefined,
        linkedinUrl: linkedinUrl ?? undefined,
        lifecycleStage: lifecycleStage ?? undefined,
        leadSource: leadSource ?? undefined,
        tags: tags ?? undefined,
      }
    })
    res.json({ success: true, count: contact.count })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.delete('/contacts/:id', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  try {
    await prisma.contact.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: { isDeleted: true, deletedAt: new Date() }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.patch('/contacts/:id/restore', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  try {
    await prisma.contact.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: { isDeleted: false, deletedAt: null }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.get('/companies', requireAuth, async (req: Request, res: Response) => {
  const showDeleted = req.query.showDeleted === 'true'
  const where: any = { tenantId: req.user!.tenantId }
  if (!showDeleted) where.isDeleted = false
  const companies = await prisma.company.findMany({
    where,
    orderBy: { name: 'asc' },
    take: 200
  })
  res.json(companies)
})

router.post('/companies', requireAuth, async (req: Request, res: Response) => {
  const { name, domain, industry, size, country, city, phone, website, linkedinUrl, description } = req.body
  if (!name) { res.status(400).json({ error: 'Name is required' }); return }
  try {
    const company = await prisma.company.create({
      data: {
        tenantId: req.user!.tenantId,
        crmSource: 'native',
        crmId: `native_${Date.now()}`,
        name,
        domain: domain || null,
        industry: industry || null,
        size: size || null,
        country: country || null,
        city: city || null,
        phone: phone || null,
        website: website || null,
        linkedinUrl: linkedinUrl || null,
        description: description || null,
        ownerId: req.user!.id,
      }
    })
    res.json(company)
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.put('/companies/:id', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  const { name, domain, industry, size, country, city, phone, website, linkedinUrl, description } = req.body
  try {
    await prisma.company.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: {
        name: name ?? undefined,
        domain: domain ?? undefined,
        industry: industry ?? undefined,
        size: size ?? undefined,
        country: country ?? undefined,
        city: city ?? undefined,
        phone: phone ?? undefined,
        website: website ?? undefined,
        linkedinUrl: linkedinUrl ?? undefined,
        description: description ?? undefined,
      }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.delete('/companies/:id', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  try {
    await prisma.company.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: { isDeleted: true, deletedAt: new Date() }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.patch('/companies/:id/restore', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  try {
    await prisma.company.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: { isDeleted: false, deletedAt: null }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.get('/deals', requireAuth, async (req: Request, res: Response) => {
  const { stage, search } = req.query
  const showDeleted = req.query.showDeleted === 'true'

  const where: any = { tenantId: req.user!.tenantId }
  if (!showDeleted) where.isDeleted = false
  if (stage) where.stage = stage
  if (search) {
    where.title = { contains: search as string, mode: 'insensitive' }
  }

  const deals = await prisma.deal.findMany({
    where,
    include: {
      company: { select: { name: true } },
      contacts: {
        include: {
          contact: { select: { firstName: true, lastName: true, email: true } }
        }
      }
    },
    orderBy: { updatedAt: 'desc' },
    take: 200
  })

  const stages = await prisma.deal.findMany({
    where: { tenantId: req.user!.tenantId, isDeleted: false },
    select: { stage: true },
    distinct: ['stage']
  })

  res.json({ deals, stages: stages.map(s => s.stage).filter(Boolean) })
})

router.post('/deals', requireAuth, async (req: Request, res: Response) => {
  const { title, stage, value, currency, companyId, expectedCloseAt, priority } = req.body
  if (!title) { res.status(400).json({ error: 'Title is required' }); return }
  try {
    const deal = await prisma.deal.create({
      data: {
        tenantId: req.user!.tenantId,
        crmSource: 'native',
        crmId: `native_${Date.now()}`,
        title,
        stage: stage || 'New',
        value: value ? parseFloat(value) : null,
        currency: currency || 'USD',
        companyId: companyId || null,
        expectedCloseAt: expectedCloseAt ? new Date(expectedCloseAt) : null,
        priority: priority || null,
        ownerId: req.user!.id,
      }
    })
    res.json(deal)
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.put('/deals/:id', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  const { title, stage, value, currency, companyId, expectedCloseAt, priority, probability, forecastCategory, lostReason } = req.body
  try {
    await prisma.deal.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: {
        title: title ?? undefined,
        stage: stage ?? undefined,
        value: value !== undefined ? (value ? parseFloat(value) : null) : undefined,
        currency: currency ?? undefined,
        companyId: companyId !== undefined ? (companyId || null) : undefined,
        expectedCloseAt: expectedCloseAt !== undefined ? (expectedCloseAt ? new Date(expectedCloseAt) : null) : undefined,
        priority: priority !== undefined ? (priority || null) : undefined,
        probability: probability !== undefined ? parseFloat(probability) : undefined,
        forecastCategory: forecastCategory ?? undefined,
        lostReason: lostReason ?? undefined,
      }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.delete('/deals/:id', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  try {
    await prisma.deal.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: { isDeleted: true, deletedAt: new Date() }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.get('/tasks', requireAuth, async (req: Request, res: Response) => {
  const showDeleted = req.query.showDeleted === 'true'
  const where: any = { tenantId: req.user!.tenantId }
  if (!showDeleted) where.isDeleted = false
  const tasks = await prisma.task.findMany({
    where,
    include: {
      deal: { select: { title: true } },
      contact: { select: { firstName: true, lastName: true } }
    },
    orderBy: [{ status: 'asc' }, { dueAt: 'asc' }],
    take: 200
  })
  res.json(tasks)
})

router.post('/tasks', requireAuth, async (req: Request, res: Response) => {
  const { title, type, dealId, contactId, dueAt, priority, body, status } = req.body
  if (!title) { res.status(400).json({ error: 'Title is required' }); return }
  try {
    const task = await prisma.task.create({
      data: {
        tenantId: req.user!.tenantId,
        crmSource: 'native',
        crmId: `native_${Date.now()}`,
        title,
        type: type || 'follow_up',
        dealId: dealId || null,
        contactId: contactId || null,
        dueAt: dueAt ? new Date(dueAt) : null,
        priority: priority || 'medium',
        body: body || null,
        ownerId: req.user!.id,
        status: status || 'open'
      }
    })
    res.json(task)
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.put('/tasks/:id', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  const { title, type, dealId, contactId, dueAt, priority, body, status } = req.body
  try {
    await prisma.task.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: {
        title: title ?? undefined,
        type: type ?? undefined,
        dealId: dealId ?? undefined,
        contactId: contactId ?? undefined,
        dueAt: dueAt ? new Date(dueAt) : undefined,
        priority: priority ?? undefined,
        body: body ?? undefined,
        status: status ?? undefined,
        completedAt: status === 'completed' ? new Date() : status === 'open' ? null : undefined,
      }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.patch('/tasks/:taskId', requireAuth, async (req: Request, res: Response) => {
  const taskId = req.params.taskId as string
  const { status } = req.body
  try {
    const task = await prisma.task.update({
      where: { id: taskId },
      data: { status, completedAt: status === 'completed' ? new Date() : null }
    })
    res.json(task)
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.delete('/tasks/:id', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  try {
    await prisma.task.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: { isDeleted: true, deletedAt: new Date() }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.get('/notes', requireAuth, async (req: Request, res: Response) => {
  const { dealId, contactId } = req.query
  const showDeleted = req.query.showDeleted === 'true'
  const where: any = { tenantId: req.user!.tenantId }
  if (!showDeleted) where.isDeleted = false
  if (dealId) where.dealId = dealId
  if (contactId) where.contactId = contactId
  const notes = await prisma.note.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 100
  })
  res.json(notes)
})

router.post('/notes', requireAuth, async (req: Request, res: Response) => {
  const { body, dealId, contactId } = req.body
  if (!body) { res.status(400).json({ error: 'Note body is required' }); return }
  try {
    const note = await prisma.note.create({
      data: {
        tenantId: req.user!.tenantId,
        crmSource: 'native',
        crmId: `native_${Date.now()}`,
        body,
        dealId: dealId || null,
        contactId: contactId || null,
        ownerId: req.user!.id,
      }
    })
    res.json(note)
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.put('/notes/:id', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  const { body, dealId, contactId } = req.body
  try {
    await prisma.note.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: {
        body: body ?? undefined,
        dealId: dealId !== undefined ? (dealId || null) : undefined,
        contactId: contactId !== undefined ? (contactId || null) : undefined,
      }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.delete('/notes/:id', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  try {
    await prisma.note.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: { isDeleted: true, deletedAt: new Date() }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.get('/activities', requireAuth, async (req: Request, res: Response) => {
  const showDeleted = req.query.showDeleted === 'true'
  const where: any = { tenantId: req.user!.tenantId }
  if (!showDeleted) where.isDeleted = false
  const activities = await prisma.activity.findMany({
    where,
    include: {
      deal: { select: { title: true } },
      contact: { select: { firstName: true, lastName: true } }
    },
    orderBy: { occurredAt: 'desc' },
    take: 200
  })
  res.json(activities)
})

router.post('/activities', requireAuth, async (req: Request, res: Response) => {
  const { type, subject, body, direction, outcome, duration, dealId, contactId, occurredAt } = req.body
  if (!type) { res.status(400).json({ error: 'Type is required' }); return }
  try {
    const activity = await prisma.activity.create({
      data: {
        tenantId: req.user!.tenantId,
        crmSource: 'native',
        crmId: `native_${Date.now()}`,
        type,
        subject: subject || null,
        body: body || null,
        direction: direction || null,
        outcome: outcome || null,
        duration: duration ? parseInt(duration) : null,
        dealId: dealId || null,
        contactId: contactId || null,
        ownerId: req.user!.id,
        occurredAt: occurredAt ? new Date(occurredAt) : new Date(),
      }
    })
    res.json(activity)
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.put('/activities/:id', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  const { type, subject, body, direction, outcome, duration, dealId, contactId, occurredAt } = req.body
  try {
    await prisma.activity.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: {
        type: type ?? undefined,
        subject: subject ?? undefined,
        body: body ?? undefined,
        direction: direction ?? undefined,
        outcome: outcome ?? undefined,
        duration: duration !== undefined ? parseInt(duration) : undefined,
        dealId: dealId !== undefined ? (dealId || null) : undefined,
        contactId: contactId !== undefined ? (contactId || null) : undefined,
        occurredAt: occurredAt ? new Date(occurredAt) : undefined,
      }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.delete('/activities/:id', requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id)
  try {
    await prisma.activity.updateMany({
      where: { id, tenantId: req.user!.tenantId },
      data: { isDeleted: true, deletedAt: new Date() }
    })
    res.json({ success: true })
  } catch (err: any) { res.status(500).json({ error: err.message }) }
})

router.get('/email-events', requireAuth, async (req: Request, res: Response) => {
  const emails = await prisma.emailEvent.findMany({
    where: { tenantId: req.user!.tenantId },
    include: {
      contact: { select: { firstName: true, lastName: true, email: true } },
      deal: { select: { title: true } }
    },
    orderBy: { sentAt: 'desc' },
    take: 100
  })
  res.json(emails)
})

router.get('/notes-all', requireAuth, async (req: Request, res: Response) => {
  const showDeleted = req.query.showDeleted === 'true'
  const where: any = { tenantId: req.user!.tenantId }
  if (!showDeleted) where.isDeleted = false
  const notes = await prisma.note.findMany({
    where,
    include: {
      deal: { select: { title: true } },
      contact: { select: { firstName: true, lastName: true } }
    },
    orderBy: { createdAt: 'desc' },
    take: 200
  })
  res.json(notes)
})

router.get('/deals/:dealId', requireAuth, async (req: Request, res: Response) => {
  const dealId = req.params.dealId as string

  try {
    const deal = await prisma.deal.findFirst({
      where: { id: dealId, tenantId: req.user!.tenantId },
      include: {
        company: true,
        contacts: {
          include: {
            contact: {
              select: {
                firstName: true, lastName: true,
                email: true, jobTitle: true, phone: true
              }
            }
          }
        },
        activities: {
          orderBy: { occurredAt: 'desc' },
          take: 20
        },
        emailEvents: {
          orderBy: { sentAt: 'desc' },
          take: 20
        },
        notes: {
          orderBy: { createdAt: 'desc' },
          take: 20
        },
        stageHistory: {
          orderBy: { changedAt: 'desc' }
        }
      }
    })

    if (!deal) {
      res.status(404).json({ error: 'Deal not found' })
      return
    }

    res.json(deal)
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/pipedrive', (req: Request, res: Response) => {
  const { tenantId } = req.query
  const params = new URLSearchParams({
    client_id: process.env.PIPEDRIVE_CLIENT_ID!,
    redirect_uri: process.env.PIPEDRIVE_REDIRECT_URI!,
    state: tenantId as string || '',
  })
  res.redirect(`${PIPEDRIVE_AUTH_URL}?${params.toString()}`)
})

router.get('/pipedrive/callback', async (req: Request, res: Response) => {
  const { code, state } = req.query
  const tenantId = state as string

  if (!code) {
    res.status(400).json({ error: 'No code provided' })
    return
  }

  try {
    const tokenRes = await axios.post(
      PIPEDRIVE_TOKEN_URL,
      new URLSearchParams({
        grant_type: 'authorization_code',
        code: code as string,
        redirect_uri: process.env.PIPEDRIVE_REDIRECT_URI!,
      }),
      {
        auth: {
          username: process.env.PIPEDRIVE_CLIENT_ID!,
          password: process.env.PIPEDRIVE_CLIENT_SECRET!,
        },
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
      }
    )

    const { access_token, refresh_token, expires_in, api_domain } = tokenRes.data

    if (!tenantId) {
      res.status(400).json({ error: 'No tenantId provided' })
      return
    }
    const finalTenantId = tenantId

    await prisma.integration.deleteMany({
      where: { tenantId: finalTenantId, provider: 'pipedrive' }
    })

    await prisma.integration.create({
      data: {
        tenantId: finalTenantId,
        provider: 'pipedrive',
        portalId: api_domain,
        instanceUrl: api_domain,
        accessToken: access_token,
        refreshToken: refresh_token,
        tokenExpiry: new Date(Date.now() + (expires_in || 3600) * 1000),
        isActive: true,
      }
    })

    const { fullSyncPipedrive } = await import('../crm/pipedrive/sync')
    fullSyncPipedrive(finalTenantId).catch(console.error)

    res.redirect('/app?connected=true')
  } catch (err: any) {
    console.error('Pipedrive OAuth error:', err.response?.data || err.message)
    res.status(500).json({ error: 'OAuth failed' })
  }
})

router.post('/pipedrive/sync', async (req: Request, res: Response) => {
  const { tenantId } = req.body
  if (!tenantId) {
    res.status(400).json({ error: 'tenantId required' })
    return
  }
  try {
    const { fullSyncPipedrive } = await import('../crm/pipedrive/sync')
    await fullSyncPipedrive(tenantId)
    res.json({ success: true })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/salesforce', (req: Request, res: Response) => {
  const { tenantId } = req.query

  const codeVerifier = crypto.randomBytes(32).toString('base64url')
  const codeChallenge = crypto
    .createHash('sha256')
    .update(codeVerifier)
    .digest('base64url')

  codeVerifiers.set(tenantId as string, codeVerifier)

  const params = new URLSearchParams({
    client_id: process.env.SALESFORCE_CLIENT_ID!,
    redirect_uri: process.env.SALESFORCE_REDIRECT_URI!,
    response_type: 'code',
    state: tenantId as string || '',
    scope: 'api id refresh_token offline_access',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  })

  res.redirect(`${SALESFORCE_AUTH_URL}?${params.toString()}`)
})


router.get('/salesforce/callback', async (req: Request, res: Response) => {
  const { code, state } = req.query
  const tenantId = state as string


  if (!code) {
    res.status(400).json({ error: 'No code provided' })
    return
  }

  if (!tenantId) {
    res.status(400).json({ error: 'No tenantId provided' })
    return
  }

  try {
    const codeVerifier = codeVerifiers.get(tenantId)
    codeVerifiers.delete(tenantId)

    const tokenRes = await axios.post(
      SALESFORCE_TOKEN_URL,
      new URLSearchParams({
        grant_type: 'authorization_code',
        code: code as string,
        redirect_uri: process.env.SALESFORCE_REDIRECT_URI!,
        client_id: process.env.SALESFORCE_CLIENT_ID!,
        client_secret: process.env.SALESFORCE_CLIENT_SECRET!,
        code_verifier: codeVerifier || '',
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    )


    const { access_token, refresh_token, instance_url } = tokenRes.data

    await prisma.integration.deleteMany({
      where: { tenantId, provider: 'salesforce' }
    })

    await prisma.integration.create({
      data: {
        tenantId,
        provider: 'salesforce',
        instanceUrl: instance_url,
        accessToken: access_token,
        refreshToken: refresh_token,
        tokenExpiry: new Date(Date.now() + 2 * 60 * 60 * 1000),
        isActive: true,
      }
    })

    const { fullSyncSalesforce } = await import('../crm/salesforce/sync')
    fullSyncSalesforce(tenantId).catch(console.error)

    res.redirect('/app?connected=true')
  } catch (err: any) {
    console.error('Salesforce OAuth error:', err.response?.data || err.message)
    res.status(500).json({ error: 'OAuth failed' })
  }
})

router.post('/salesforce/sync', async (req: Request, res: Response) => {
  const { tenantId } = req.body
  if (!tenantId) {
    res.status(400).json({ error: 'tenantId required' })
    return
  }
  try {
    const { fullSyncSalesforce } = await import('../crm/salesforce/sync')
    await fullSyncSalesforce(tenantId)
    res.json({ success: true })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/google', (req: Request, res: Response) => {
  const { tenantId } = req.query
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: process.env.GOOGLE_REDIRECT_URI!,
    response_type: 'code',
    scope: [
      'https://www.googleapis.com/auth/calendar.readonly',
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/userinfo.email',
    ].join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state: tenantId as string || '',
  })
  res.redirect(`${GOOGLE_AUTH_URL}?${params.toString()}`)
})

router.get('/google/callback', async (req: Request, res: Response) => {
  const { code, state } = req.query
  const tenantId = state as string

  if (!code || !tenantId) {
    res.status(400).json({ error: 'Missing code or tenantId' })
    return
  }

  try {
    const tokenRes = await axios.post(
      GOOGLE_TOKEN_URL,
      new URLSearchParams({
        grant_type: 'authorization_code',
        code: code as string,
        redirect_uri: process.env.GOOGLE_REDIRECT_URI!,
        client_id: process.env.GOOGLE_CLIENT_ID!,
        client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    )

    const { access_token, refresh_token, expires_in } = tokenRes.data

    await prisma.integration.deleteMany({
      where: { tenantId, provider: 'google' }
    })

    await prisma.integration.create({
      data: {
        tenantId,
        provider: 'google',
        accessToken: access_token,
        refreshToken: refresh_token,
        tokenExpiry: new Date(Date.now() + expires_in * 1000),
        isActive: true,
      }
    })

    res.redirect('/app?connected=true')
  } catch (err: any) {
    console.error('Google OAuth error:', err.response?.data || err.message)
    res.status(500).json({ error: 'OAuth failed' })
  }
})

router.post('/google/sync', async (req: Request, res: Response) => {
  const { tenantId } = req.body
  if (!tenantId) {
    res.status(400).json({ error: 'tenantId required' })
    return
  }
  try {
    const { syncGoogleCalendar } = await import('../crm/google/calendar')
    await syncGoogleCalendar(tenantId)
    res.json({ success: true })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/calendar/upcoming', requireAuth, async (req: Request, res: Response) => {
  try {
    const { getUpcomingMeetings } = await import('../crm/google/calendar')
    const meetings = await getUpcomingMeetings(req.user!.tenantId)
    res.json(meetings)
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/calendar/reschedule', requireAuth, async (req: Request, res: Response) => {
  const { eventId, newStartTime, newEndTime, sendEmail, emailPreview } = req.body

  if (!eventId || !newStartTime || !newEndTime) {
    res.status(400).json({ error: 'eventId, newStartTime and newEndTime required' })
    return
  }

  try {
    const { rescheduleMeeting } = await import('../crm/google/calendar')

    if (!sendEmail) {
      const preview = emailPreview || `Hi, I'd like to reschedule our meeting to ${new Date(newStartTime).toLocaleString()}. Please let me know if this works for you.`
      res.json({ preview, eventId, newStartTime, newEndTime })
      return
    }

    const updated = await rescheduleMeeting(req.user!.tenantId, eventId, newStartTime, newEndTime)
    res.json({ success: true, event: updated })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

export default router