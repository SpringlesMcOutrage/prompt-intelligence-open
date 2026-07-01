import axios from 'axios'
import { prisma } from '../../db/prisma'

async function getAccessToken(tenantId: string): Promise<{ token: string; domain: string }> {
  const integration = await prisma.integration.findFirst({
    where: { tenantId, provider: 'pipedrive', isActive: true }
  })
  if (!integration) throw new Error('No Pipedrive integration found')

  const expiresIn5Min = new Date(Date.now() + 5 * 60 * 1000)
  if (!integration.tokenExpiry || integration.tokenExpiry < expiresIn5Min) {
    console.log('Refreshing Pipedrive token...')

    const res = await axios.post(
      'https://oauth.pipedrive.com/oauth/token',
      new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: integration.refreshToken!,
      }),
      {
        auth: {
          username: process.env.PIPEDRIVE_CLIENT_ID!,
          password: process.env.PIPEDRIVE_CLIENT_SECRET!,
        },
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
      }
    )

    const { access_token, refresh_token, expires_in } = res.data

    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        accessToken: access_token,
        refreshToken: refresh_token,
        tokenExpiry: new Date(Date.now() + (expires_in || 3600) * 1000),
      }
    })

    const rawDomain = integration.instanceUrl || 'api.pipedrive.com'
    const cleanDomain = rawDomain.replace(/^https?:\/\//, '').replace(/\/$/, '')
    return { token: access_token, domain: cleanDomain }
  }

  const rawDomain = integration.instanceUrl || 'api.pipedrive.com'
  const cleanDomain = rawDomain.replace(/^https?:\/\//, '').replace(/\/$/, '')
  return { token: integration.accessToken, domain: cleanDomain }
}

function apiUrl(domain: string, path: string) {
  const cleanDomain = domain.replace(/^https?:\/\//, '').replace(/\/$/, '')
  return `https://${cleanDomain}/api/v2${path}`
}

async function syncPersons(tenantId: string, token: string, domain: string) {
  let cursor: string | undefined
  let total = 0

  do {
    const res = await axios.get(apiUrl(domain, '/persons'), {
      headers: { Authorization: `Bearer ${token}` },
      params: { limit: 100, cursor }
    })

    const { data, additional_data } = res.data

    for (const person of data || []) {
      const email = person.emails?.[0]?.value || null
      const phone = person.phones?.[0]?.value || null

      await prisma.contact.upsert({
        where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'pipedrive', crmId: String(person.id) } },
        update: {
          firstName: person.first_name,
          lastName: person.last_name,
          email,
          phone,
          jobTitle: person.job_title,
          ownerId: String(person.owner_id?.id || ''),
          crmUpdatedAt: person.update_time ? new Date(person.update_time) : null,
        },
        create: {
          tenantId,
          crmSource: 'pipedrive',
          crmId: String(person.id),
          firstName: person.first_name,
          lastName: person.last_name,
          email,
          phone,
          jobTitle: person.job_title,
          ownerId: String(person.owner_id?.id || ''),
          crmCreatedAt: person.add_time ? new Date(person.add_time) : null,
          crmUpdatedAt: person.update_time ? new Date(person.update_time) : null,
        }
      })
      total++
    }

    cursor = additional_data?.next_cursor
  } while (cursor)

  console.log(`✓ Synced ${total} Pipedrive contacts`)
  return total
}

async function syncOrganizations(tenantId: string, token: string, domain: string) {
  let cursor: string | undefined
  let total = 0

  do {
    const res = await axios.get(apiUrl(domain, '/organizations'), {
      headers: { Authorization: `Bearer ${token}` },
      params: { limit: 100, cursor }
    })

    const { data, additional_data } = res.data

    for (const org of data || []) {
      await prisma.company.upsert({
        where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'pipedrive', crmId: String(org.id) } },
        update: {
          name: org.name || 'Unknown',
          country: org.country_code,
          ownerId: String(org.owner_id?.id || ''),
          crmUpdatedAt: org.update_time ? new Date(org.update_time) : null,
        },
        create: {
          tenantId,
          crmSource: 'pipedrive',
          crmId: String(org.id),
          name: org.name || 'Unknown',
          country: org.country_code,
          ownerId: String(org.owner_id?.id || ''),
          crmCreatedAt: org.add_time ? new Date(org.add_time) : null,
          crmUpdatedAt: org.update_time ? new Date(org.update_time) : null,
        }
      })
      total++
    }

    cursor = additional_data?.next_cursor
  } while (cursor)

  console.log(`✓ Synced ${total} Pipedrive organizations`)
  return total
}

async function syncDeals(tenantId: string, token: string, domain: string) {
  let cursor: string | undefined
  let total = 0

  do {
    const res = await axios.get(apiUrl(domain, '/deals'), {
      headers: { Authorization: `Bearer ${token}` },
      params: { limit: 100, cursor }
    })

    const { data, additional_data } = res.data

    for (const deal of data || []) {
      let dbCompanyId = null
      if (deal.org_id?.value) {
        const company = await prisma.company.findFirst({
          where: { tenantId, crmId: String(deal.org_id.value) }
        })
        dbCompanyId = company?.id || null
      }

      const isWon = deal.status === 'won'
      const isLost = deal.status === 'lost'

      await prisma.deal.upsert({
        where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'pipedrive', crmId: String(deal.id) } },
        update: {
          title: deal.title,
          stage: deal.stage_id ? String(deal.stage_id) : 'Unknown',
          pipeline: deal.pipeline_id ? String(deal.pipeline_id) : null,
          value: deal.value || null,
          currency: deal.currency || 'USD',
          probability: deal.probability || null,
          ownerId: String(deal.owner_id?.id || ''),
          companyId: dbCompanyId,
          expectedCloseAt: deal.expected_close_date ? new Date(deal.expected_close_date) : null,
          isWon,
          isLost,
          lostReason: deal.lost_reason,
          crmUpdatedAt: deal.update_time ? new Date(deal.update_time) : null,
        },
        create: {
          tenantId,
          crmSource: 'pipedrive',
          crmId: String(deal.id),
          title: deal.title,
          stage: deal.stage_id ? String(deal.stage_id) : 'Unknown',
          pipeline: deal.pipeline_id ? String(deal.pipeline_id) : null,
          value: deal.value || null,
          currency: deal.currency || 'USD',
          probability: deal.probability || null,
          ownerId: String(deal.owner_id?.id || ''),
          companyId: dbCompanyId,
          expectedCloseAt: deal.expected_close_date ? new Date(deal.expected_close_date) : null,
          isWon,
          isLost,
          lostReason: deal.lost_reason,
          crmCreatedAt: deal.add_time ? new Date(deal.add_time) : null,
          crmUpdatedAt: deal.update_time ? new Date(deal.update_time) : null,
        }
      })
      total++
    }

    cursor = additional_data?.next_cursor
  } while (cursor)

  console.log(`✓ Synced ${total} Pipedrive deals`)
  return total
}

async function syncActivities(tenantId: string, token: string, domain: string) {
  let cursor: string | undefined
  let total = 0

  do {
    const res = await axios.get(apiUrl(domain, '/activities'), {
      headers: { Authorization: `Bearer ${token}` },
      params: { limit: 100, cursor }
    })

    const { data, additional_data } = res.data

    for (const activity of data || []) {
      let dbDealId = null
      let dbContactId = null

      if (activity.deal_id) {
        const deal = await prisma.deal.findFirst({
          where: { tenantId, crmId: String(activity.deal_id) }
        })
        dbDealId = deal?.id || null
      }

      if (activity.person_id) {
        const contact = await prisma.contact.findFirst({
          where: { tenantId, crmId: String(activity.person_id) }
        })
        dbContactId = contact?.id || null
      }

      const typeMap: Record<string, string> = {
        call: 'call',
        meeting: 'meeting',
        email: 'email',
        task: 'task',
        deadline: 'task',
        lunch: 'meeting',
      }

      await prisma.activity.upsert({
        where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'pipedrive', crmId: String(activity.id) } },
        update: {
          type: typeMap[activity.type] || 'task',
          subject: activity.subject,
          body: activity.note,
          outcome: activity.done ? 'completed' : null,
          dealId: dbDealId,
          contactId: dbContactId,
          ownerId: String(activity.user_id || ''),
          occurredAt: activity.due_date ? new Date(activity.due_date) : new Date(),
        },
        create: {
          tenantId,
          crmSource: 'pipedrive',
          crmId: String(activity.id),
          type: typeMap[activity.type] || 'task',
          subject: activity.subject,
          body: activity.note,
          outcome: activity.done ? 'completed' : null,
          dealId: dbDealId,
          contactId: dbContactId,
          ownerId: String(activity.user_id || ''),
          occurredAt: activity.due_date ? new Date(activity.due_date) : new Date(),
        }
      })
      total++
    }

    cursor = additional_data?.next_cursor
  } while (cursor)

  console.log(`✓ Synced ${total} Pipedrive activities`)
  return total
}

export async function fullSyncPipedrive(tenantId: string) {
  console.log(`Starting Pipedrive full sync for tenant ${tenantId}...`)
  const { token, domain } = await getAccessToken(tenantId)

  const [contacts, companies] = await Promise.all([
    syncPersons(tenantId, token, domain),
    syncOrganizations(tenantId, token, domain),
  ])

  const deals = await syncDeals(tenantId, token, domain)
  const activities = await syncActivities(tenantId, token, domain)

  const total = contacts + companies + deals + activities

  await prisma.syncLog.create({
    data: {
      tenantId,
      provider: 'pipedrive',
      entity: 'full',
      status: 'success',
      recordsTotal: total,
      recordsSynced: total,
      startedAt: new Date(),
      completedAt: new Date(),
    }
  })

  console.log(`✓ Pipedrive sync complete: ${deals} deals, ${contacts} contacts, ${companies} companies, ${activities} activities`)
}