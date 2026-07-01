import axios from 'axios'
import { prisma } from '../../db/prisma'

const BASE_URL = 'https://api.hubapi.com'

async function refreshAccessToken(integration: any): Promise<string> {
  const res = await axios.post(
    'https://api.hubapi.com/oauth/v1/token',
    new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: process.env.HUBSPOT_CLIENT_ID!,
      client_secret: process.env.HUBSPOT_CLIENT_SECRET!,
      refresh_token: integration.refreshToken!,
    }),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
  )

  const { access_token, refresh_token, expires_in } = res.data

  await prisma.integration.update({
    where: { id: integration.id },
    data: {
      accessToken: access_token,
      refreshToken: refresh_token,
      tokenExpiry: new Date(Date.now() + expires_in * 1000),
    }
  })

  return access_token
}

async function getAccessToken(tenantId: string): Promise<string> {
  const integration = await prisma.integration.findFirst({
    where: { tenantId, provider: 'hubspot', isActive: true }
  })
  if (!integration) throw new Error('No HubSpot integration found')

  const expiresIn5Min = new Date(Date.now() + 5 * 60 * 1000)
  if (!integration.tokenExpiry || integration.tokenExpiry < expiresIn5Min) {
    console.log('Refreshing HubSpot token...')
    return await refreshAccessToken(integration)
  }

  return integration.accessToken
}

async function fetchStageMap(accessToken: string): Promise<Map<string, string>> {
  const stageMap = new Map<string, string>()
  try {
    const res = await axios.get(`${BASE_URL}/crm/v3/pipelines/deals`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    for (const pipeline of res.data.results || []) {
      for (const stage of pipeline.stages || []) {
        stageMap.set(stage.id, stage.label)
      }
    }
  } catch (err) {
    console.error('Failed to fetch HubSpot stage map:', err)
  }
  return stageMap
}

async function syncDeals(tenantId: string, accessToken: string, stageMap: Map<string, string>) {
  let after: string | undefined
  let total = 0

  do {
    const res = await axios.get(`${BASE_URL}/crm/v3/objects/deals`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        limit: 100,
        after,
        properties: [
          'dealname', 'dealstage', 'pipeline', 'amount', 'currency',
          'hubspot_owner_id', 'closedate', 'createdate', 'hs_lastmodifieddate',
          'hs_deal_stage_probability', 'closed_lost_reason', 'dealtype',
          'hs_priority', 'hs_forecast_category', 'notes_last_contacted',
          'notes_last_updated', 'days_to_close'
        ].join(','),
      }
    })

    const { results, paging } = res.data

    for (const deal of results) {
      const p = deal.properties
      await prisma.deal.upsert({
        where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'hubspot', crmId: deal.id } },
        update: {
          title: p.dealname || 'Untitled',
          stage: (p.dealstage ? (stageMap.get(p.dealstage) || p.dealstage) : ''),
          pipeline: p.pipeline,
          value: p.amount ? parseFloat(p.amount) : null,
          currency: p.currency || 'USD',
          probability: p.hs_deal_stage_probability ? parseFloat(p.hs_deal_stage_probability) : null,
          ownerId: null,
          expectedCloseAt: p.closedate ? new Date(p.closedate) : null,
          lastActivityAt: p.notes_last_updated ? new Date(p.notes_last_updated) : null,
          lastContactedAt: p.notes_last_contacted ? new Date(p.notes_last_contacted) : null,
          forecastCategory: p.hs_forecast_category,
          lostReason: p.closed_lost_reason,
          type: p.dealtype,
          priority: p.hs_priority,
          crmUpdatedAt: p.hs_lastmodifieddate ? new Date(p.hs_lastmodifieddate) : null,
        },
        create: {
          tenantId,
          crmSource: 'hubspot',
          crmId: deal.id,
          title: p.dealname || 'Untitled',
          stage: (p.dealstage ? (stageMap.get(p.dealstage) || p.dealstage) : ''),
          pipeline: p.pipeline,
          value: p.amount ? parseFloat(p.amount) : null,
          currency: p.currency || 'USD',
          probability: p.hs_deal_stage_probability ? parseFloat(p.hs_deal_stage_probability) : null,
          ownerId: null,
          expectedCloseAt: p.closedate ? new Date(p.closedate) : null,
          lastActivityAt: p.notes_last_updated ? new Date(p.notes_last_updated) : null,
          lastContactedAt: p.notes_last_contacted ? new Date(p.notes_last_contacted) : null,
          forecastCategory: p.hs_forecast_category,
          lostReason: p.closed_lost_reason,
          type: p.dealtype,
          priority: p.hs_priority,
          crmCreatedAt: p.createdate ? new Date(p.createdate) : null,
          crmUpdatedAt: p.hs_lastmodifieddate ? new Date(p.hs_lastmodifieddate) : null,
        }
      })
      total++
    }

    after = paging?.next?.after
  } while (after)

  console.log(`✓ Synced ${total} deals`)
  return total
}

async function syncContacts(tenantId: string, accessToken: string) {
  let after: string | undefined
  let total = 0

  do {
    const res = await axios.get(`${BASE_URL}/crm/v3/objects/contacts`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        limit: 100,
        after,
        properties: [
          'firstname', 'lastname', 'email', 'phone', 'mobilephone',
          'jobtitle', 'department', 'linkedinbio', 'twitterhandle',
          'hubspot_owner_id', 'leadsource', 'lifecyclestage',
          'notes_last_contacted', 'notes_last_updated',
          'hs_email_optout', 'hubspotscore', 'createdate', 'lastmodifieddate'
        ].join(','),
      }
    })

    const { results, paging } = res.data

    for (const contact of results) {
      const p = contact.properties
      await prisma.contact.upsert({
        where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'hubspot', crmId: contact.id } },
        update: {
          firstName: p.firstname,
          lastName: p.lastname,
          email: p.email,
          phone: p.phone,
          mobilePhone: p.mobilephone,
          jobTitle: p.jobtitle,
          department: p.department,
          linkedinUrl: p.linkedinbio,
          twitterHandle: p.twitterhandle,
          ownerId: null,
          leadSource: p.leadsource,
          lifecycleStage: p.lifecyclestage,
          lastContactedAt: p.notes_last_contacted ? new Date(p.notes_last_contacted) : null,
          lastActivityAt: p.notes_last_updated ? new Date(p.notes_last_updated) : null,
          emailOptOut: p.hs_email_optout === 'true',
          score: p.hubspotscore ? parseInt(p.hubspotscore) : null,
          crmUpdatedAt: p.lastmodifieddate ? new Date(p.lastmodifieddate) : null,
        },
        create: {
          tenantId,
          crmSource: 'hubspot',
          crmId: contact.id,
          firstName: p.firstname,
          lastName: p.lastname,
          email: p.email,
          phone: p.phone,
          mobilePhone: p.mobilephone,
          jobTitle: p.jobtitle,
          department: p.department,
          linkedinUrl: p.linkedinbio,
          twitterHandle: p.twitterhandle,
          ownerId: null,
          leadSource: p.leadsource,
          lifecycleStage: p.lifecyclestage,
          lastContactedAt: p.notes_last_contacted ? new Date(p.notes_last_contacted) : null,
          lastActivityAt: p.notes_last_updated ? new Date(p.notes_last_updated) : null,
          emailOptOut: p.hs_email_optout === 'true',
          score: p.hubspotscore ? parseInt(p.hubspotscore) : null,
          crmCreatedAt: p.createdate ? new Date(p.createdate) : null,
          crmUpdatedAt: p.lastmodifieddate ? new Date(p.lastmodifieddate) : null,
        }
      })
      total++
    }

    after = paging?.next?.after
  } while (after)

  console.log(`✓ Synced ${total} contacts`)
  return total
}

async function syncCompanies(tenantId: string, accessToken: string) {
  let after: string | undefined
  let total = 0

  do {
    const res = await axios.get(`${BASE_URL}/crm/v3/objects/companies`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        limit: 100,
        after,
        properties: [
          'name', 'domain', 'industry', 'numberofemployees', 'annualrevenue',
          'country', 'city', 'phone', 'website', 'linkedin_company_page',
          'description', 'hubspot_owner_id', 'createdate', 'hs_lastmodifieddate'
        ].join(','),
      }
    })

    const { results, paging } = res.data

    for (const company of results) {
      const p = company.properties
      await prisma.company.upsert({
        where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'hubspot', crmId: company.id } },
        update: {
          name: p.name || 'Unknown',
          domain: p.domain,
          industry: p.industry,
          size: p.numberofemployees,
          revenue: p.annualrevenue ? parseFloat(p.annualrevenue) : null,
          country: p.country,
          city: p.city,
          phone: p.phone,
          website: p.website,
          linkedinUrl: p.linkedin_company_page,
          description: p.description,
          ownerId: null,
          crmUpdatedAt: p.hs_lastmodifieddate ? new Date(p.hs_lastmodifieddate) : null,
        },
        create: {
          tenantId,
          crmSource: 'hubspot',
          crmId: company.id,
          name: p.name || 'Unknown',
          domain: p.domain,
          industry: p.industry,
          size: p.numberofemployees,
          revenue: p.annualrevenue ? parseFloat(p.annualrevenue) : null,
          country: p.country,
          city: p.city,
          phone: p.phone,
          website: p.website,
          linkedinUrl: p.linkedin_company_page,
          description: p.description,
          ownerId: null,
          crmCreatedAt: p.createdate ? new Date(p.createdate) : null,
          crmUpdatedAt: p.hs_lastmodifieddate ? new Date(p.hs_lastmodifieddate) : null,
        }
      })
      total++
    }

    after = paging?.next?.after
  } while (after)

  console.log(`✓ Synced ${total} companies`)
  return total
}

async function syncOwners(tenantId: string, accessToken: string) {
  const res = await axios.get(`${BASE_URL}/crm/v3/owners`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    params: { limit: 100 }
  })

  const owners: Record<string, string> = {}
  for (const owner of res.data.results) {
    owners[owner.id] = `${owner.firstName || ''} ${owner.lastName || ''}`.trim()
  }

  console.log(`✓ Fetched ${Object.keys(owners).length} owners`)
  return owners
}

async function syncEmailEvents(tenantId: string, accessToken: string) {
  let after: string | undefined
  let total = 0

  do {
    const res = await axios.get(`${BASE_URL}/crm/v3/objects/emails`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        limit: 100,
        after,
        properties: [
          'hs_email_subject', 'hs_email_text', 'hs_email_status',
          'hs_email_direction', 'hs_timestamp', 'hubspot_owner_id',
          'hs_email_opens_count', 'hs_email_clicks_count',
          'hs_email_replies_count', 'hs_email_bounce'
        ].join(','),
        associations: 'contacts,deals'
      }
    })

    const { results, paging } = res.data

    for (const email of results) {
      const p = email.properties
      const contactId = email.associations?.contacts?.results?.[0]?.id
      const dealId = email.associations?.deals?.results?.[0]?.id

      let dbContactId = null
      let dbDealId = null

      if (contactId) {
        const contact = await prisma.contact.findFirst({
          where: { tenantId, crmId: contactId }
        })
        dbContactId = contact?.id || null
      }

      if (dealId) {
        const deal = await prisma.deal.findFirst({
          where: { tenantId, crmId: dealId }
        })
        dbDealId = deal?.id || null
      }

      await prisma.emailEvent.upsert({
        where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'hubspot', crmId: email.id } },
        update: {
          subject: p.hs_email_subject,
          opens: parseInt(p.hs_email_opens_count || '0'),
          clicks: parseInt(p.hs_email_clicks_count || '0'),
          replies: parseInt(p.hs_email_replies_count || '0'),
          bounced: p.hs_email_bounce === 'true',
          sentAt: p.hs_timestamp ? new Date(p.hs_timestamp) : null,
          contactId: dbContactId,
          dealId: dbDealId,
        },
        create: {
          tenantId,
          crmSource: 'hubspot',
          crmId: email.id,
          subject: p.hs_email_subject,
          opens: parseInt(p.hs_email_opens_count || '0'),
          clicks: parseInt(p.hs_email_clicks_count || '0'),
          replies: parseInt(p.hs_email_replies_count || '0'),
          bounced: p.hs_email_bounce === 'true',
          sentAt: p.hs_timestamp ? new Date(p.hs_timestamp) : null,
          contactId: dbContactId,
          dealId: dbDealId,
        }
      })
      total++
    }

    after = paging?.next?.after
  } while (after)

  console.log(`✓ Synced ${total} emails`)
  return total
}

async function syncNotes(tenantId: string, accessToken: string) {
  let after: string | undefined
  let total = 0

  do {
    const res = await axios.get(`${BASE_URL}/crm/v3/objects/notes`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        limit: 100,
        after,
        properties: ['hs_note_body', 'hs_timestamp', 'hubspot_owner_id'].join(','),
        associations: 'contacts,deals'
      }
    })

    const { results, paging } = res.data

    for (const note of results) {
      const p = note.properties
      const contactId = note.associations?.contacts?.results?.[0]?.id
      const dealId = note.associations?.deals?.results?.[0]?.id

      let dbContactId = null
      let dbDealId = null

      if (contactId) {
        const contact = await prisma.contact.findFirst({ where: { tenantId, crmId: contactId } })
        dbContactId = contact?.id || null
      }

      if (dealId) {
        const deal = await prisma.deal.findFirst({ where: { tenantId, crmId: dealId } })
        dbDealId = deal?.id || null
      }

      await prisma.note.upsert({
        where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'hubspot', crmId: note.id } },
        update: {
          body: p.hs_note_body || '',
          contactId: dbContactId,
          dealId: dbDealId,
          ownerId: null,
        },
        create: {
          tenantId,
          crmSource: 'hubspot',
          crmId: note.id,
          body: p.hs_note_body || '',
          contactId: dbContactId,
          dealId: dbDealId,
          ownerId: null,
        }
      })
      total++
    }

    after = paging?.next?.after
  } while (after)

  console.log(`✓ Synced ${total} notes`)
  return total
}

async function syncTasks(tenantId: string, accessToken: string) {
  let after: string | undefined
  let total = 0

  do {
    const res = await axios.get(`${BASE_URL}/crm/v3/objects/tasks`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        limit: 100,
        after,
        properties: [
          'hs_task_subject', 'hs_task_body', 'hs_task_status',
          'hs_task_priority', 'hs_task_type', 'hs_timestamp',
          'hubspot_owner_id', 'hs_task_completion_date'
        ].join(','),
        associations: 'contacts,deals'
      }
    })

    const { results, paging } = res.data

    for (const task of results) {
      const p = task.properties
      const contactId = task.associations?.contacts?.results?.[0]?.id
      const dealId = task.associations?.deals?.results?.[0]?.id

      let dbContactId = null
      let dbDealId = null

      if (contactId) {
        const contact = await prisma.contact.findFirst({ where: { tenantId, crmId: contactId } })
        dbContactId = contact?.id || null
      }

      if (dealId) {
        const deal = await prisma.deal.findFirst({ where: { tenantId, crmId: dealId } })
        dbDealId = deal?.id || null
      }

      await prisma.task.upsert({
        where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'hubspot', crmId: task.id } },
        update: {
          title: p.hs_task_subject || 'Untitled Task',
          body: p.hs_task_body,
          status: p.hs_task_status?.toLowerCase() === 'completed' ? 'completed' : 'open',
          priority: p.hs_task_priority?.toLowerCase() || 'medium',
          type: p.hs_task_type?.toLowerCase() || 'follow_up',
          dueAt: p.hs_timestamp ? new Date(p.hs_timestamp) : null,
          completedAt: p.hs_task_completion_date ? new Date(p.hs_task_completion_date) : null,
          contactId: dbContactId,
          dealId: dbDealId,
          ownerId: null,
        },
        create: {
          tenantId,
          crmSource: 'hubspot',
          crmId: task.id,
          title: p.hs_task_subject || 'Untitled Task',
          body: p.hs_task_body,
          status: p.hs_task_status?.toLowerCase() === 'completed' ? 'completed' : 'open',
          priority: p.hs_task_priority?.toLowerCase() || 'medium',
          type: p.hs_task_type?.toLowerCase() || 'follow_up',
          dueAt: p.hs_timestamp ? new Date(p.hs_timestamp) : null,
          completedAt: p.hs_task_completion_date ? new Date(p.hs_task_completion_date) : null,
          contactId: dbContactId,
          dealId: dbDealId,
          ownerId: null,
        }
      })
      total++
    }

    after = paging?.next?.after
  } while (after)

  console.log(`✓ Synced ${total} tasks`)
  return total
}

async function syncCalls(tenantId: string, accessToken: string) {
  let after: string | undefined
  let total = 0

  do {
    const res = await axios.get(`${BASE_URL}/crm/v3/objects/calls`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        limit: 100,
        after,
        properties: [
          'hs_call_title', 'hs_call_body', 'hs_call_duration',
          'hs_call_direction', 'hs_call_disposition', 'hs_timestamp',
          'hubspot_owner_id', 'hs_call_status'
        ].join(','),
        associations: 'contacts,deals'
      }
    })

    const { results, paging } = res.data

    for (const call of results) {
      const p = call.properties
      const contactId = call.associations?.contacts?.results?.[0]?.id
      const dealId = call.associations?.deals?.results?.[0]?.id

      let dbContactId = null
      let dbDealId = null

      if (contactId) {
        const contact = await prisma.contact.findFirst({ where: { tenantId, crmId: contactId } })
        dbContactId = contact?.id || null
      }

      if (dealId) {
        const deal = await prisma.deal.findFirst({ where: { tenantId, crmId: dealId } })
        dbDealId = deal?.id || null
      }

      await prisma.activity.upsert({
        where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'hubspot', crmId: call.id } },
        update: {
          type: 'call',
          subject: p.hs_call_title,
          body: p.hs_call_body,
          duration: p.hs_call_duration ? parseInt(p.hs_call_duration) : null,
          direction: p.hs_call_direction?.toLowerCase(),
          outcome: p.hs_call_disposition,
          contactId: dbContactId,
          dealId: dbDealId,
          ownerId: null,
          occurredAt: p.hs_timestamp ? new Date(p.hs_timestamp) : new Date(),
        },
        create: {
          tenantId,
          crmSource: 'hubspot',
          crmId: call.id,
          type: 'call',
          subject: p.hs_call_title,
          body: p.hs_call_body,
          duration: p.hs_call_duration ? parseInt(p.hs_call_duration) : null,
          direction: p.hs_call_direction?.toLowerCase(),
          outcome: p.hs_call_disposition,
          contactId: dbContactId,
          dealId: dbDealId,
          ownerId: null,
          occurredAt: p.hs_timestamp ? new Date(p.hs_timestamp) : new Date(),
        }
      })
      total++
    }

    after = paging?.next?.after
  } while (after)

  console.log(`✓ Synced ${total} calls`)
  return total
}

async function syncMeetings(tenantId: string, accessToken: string) {
  let after: string | undefined
  let total = 0

  do {
    const res = await axios.get(`${BASE_URL}/crm/v3/objects/meetings`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        limit: 100,
        after,
        properties: [
          'hs_meeting_title', 'hs_meeting_body', 'hs_meeting_start_time',
          'hs_meeting_end_time', 'hs_meeting_outcome', 'hubspot_owner_id',
          'hs_internal_meeting_notes'
        ].join(','),
        associations: 'contacts,deals'
      }
    })

    const { results, paging } = res.data

    for (const meeting of results) {
      const p = meeting.properties
      const contactId = meeting.associations?.contacts?.results?.[0]?.id
      const dealId = meeting.associations?.deals?.results?.[0]?.id

      let dbContactId = null
      let dbDealId = null

      if (contactId) {
        const contact = await prisma.contact.findFirst({ where: { tenantId, crmId: contactId } })
        dbContactId = contact?.id || null
      }

      if (dealId) {
        const deal = await prisma.deal.findFirst({ where: { tenantId, crmId: dealId } })
        dbDealId = deal?.id || null
      }

      const start = p.hs_meeting_start_time ? new Date(parseInt(p.hs_meeting_start_time)) : new Date()
      const end = p.hs_meeting_end_time ? new Date(parseInt(p.hs_meeting_end_time)) : null
      const duration = end ? Math.round((end.getTime() - start.getTime()) / 1000) : null

      await prisma.activity.upsert({
        where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'hubspot', crmId: meeting.id } },
        update: {
          type: 'meeting',
          subject: p.hs_meeting_title,
          body: p.hs_meeting_body || p.hs_internal_meeting_notes,
          duration,
          outcome: p.hs_meeting_outcome,
          contactId: dbContactId,
          dealId: dbDealId,
          ownerId: null,
          occurredAt: start,
        },
        create: {
          tenantId,
          crmSource: 'hubspot',
          crmId: meeting.id,
          type: 'meeting',
          subject: p.hs_meeting_title,
          body: p.hs_meeting_body || p.hs_internal_meeting_notes,
          duration,
          outcome: p.hs_meeting_outcome,
          contactId: dbContactId,
          dealId: dbDealId,
          ownerId: null,
          occurredAt: start,
        }
      })
      total++
    }

    after = paging?.next?.after
  } while (after)

  console.log(`✓ Synced ${total} meetings`)
  return total
}

async function syncStageHistory(tenantId: string, accessToken: string) {
  const deals = await prisma.deal.findMany({
    where: { tenantId, crmSource: 'hubspot' },
    select: { id: true, crmId: true }
  })

  let total = 0

  for (const deal of deals) {
    try {
      const res = await axios.get(
        `${BASE_URL}/crm/v3/objects/deals/${deal.crmId}/properties/history`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      )

      const stageHistory = res.data.dealstage || []

      for (let i = 0; i < stageHistory.length; i++) {
        const entry = stageHistory[i]
        const next = stageHistory[i + 1]
        const changedAt = new Date(entry.timestamp)
        const nextAt = next ? new Date(next.timestamp) : new Date()
        const daysInStage = Math.round((nextAt.getTime() - changedAt.getTime()) / (1000 * 60 * 60 * 24))

        await prisma.stageHistory.upsert({
          where: {
            id: `${deal.id}_${entry.timestamp}`
          },
          update: {
            toStage: entry.value,
            fromStage: i > 0 ? stageHistory[i - 1].value : null,
            daysInStage,
          },
          create: {
            id: `${deal.id}_${entry.timestamp}`,
            dealId: deal.id,
            toStage: entry.value,
            fromStage: i > 0 ? stageHistory[i - 1].value : null,
            changedAt,
            daysInStage,
          }
        })
        total++
      }
    } catch (err) {
    }
  }

  console.log(`✓ Synced ${total} stage history entries`)
  return total
}

async function syncDealContactAssociations(tenantId: string, accessToken: string) {
  const deals = await prisma.deal.findMany({
    where: { tenantId, crmSource: 'hubspot' },
    select: { id: true, crmId: true }
  })

  let total = 0

  for (const deal of deals) {
    try {
      const res = await axios.get(
        `${BASE_URL}/crm/v3/objects/deals/${deal.crmId}/associations/contacts`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      )

      for (const assoc of res.data.results || []) {
        const contact = await prisma.contact.findFirst({
          where: { tenantId, crmId: assoc.id }
        })

        if (contact) {
          await prisma.dealContact.upsert({
            where: { dealId_contactId: { dealId: deal.id, contactId: contact.id } },
            update: {},
            create: { dealId: deal.id, contactId: contact.id }
          })
          total++
        }
      }
    } catch (err) {
    }
  }

  console.log(`✓ Synced ${total} deal-contact associations`)
  return total
}

export async function fullSync(tenantId: string) {
  console.log(`Starting full sync for tenant ${tenantId}...`)
  const accessToken = await getAccessToken(tenantId)

  const stageMap = await fetchStageMap(accessToken)

  const [deals, contacts, companies] = await Promise.all([
    syncDeals(tenantId, accessToken, stageMap),
    syncContacts(tenantId, accessToken),
    syncCompanies(tenantId, accessToken),
  ])

  const [emails, notes, tasks, calls, meetings] = await Promise.all([
    syncEmailEvents(tenantId, accessToken),
    syncNotes(tenantId, accessToken),
    syncTasks(tenantId, accessToken),
    syncCalls(tenantId, accessToken),
    syncMeetings(tenantId, accessToken),
  ])

  await syncDealContactAssociations(tenantId, accessToken)
  await syncStageHistory(tenantId, accessToken)

  const total = deals + contacts + companies + emails + notes + tasks + calls + meetings

  await prisma.syncLog.create({
    data: {
      tenantId,
      provider: 'hubspot',
      entity: 'full',
      status: 'success',
      recordsTotal: total,
      recordsSynced: total,
      startedAt: new Date(),
      completedAt: new Date(),
    }
  })

  console.log(`✓ Full sync complete: ${deals} deals, ${contacts} contacts, ${companies} companies, ${emails} emails, ${notes} notes, ${tasks} tasks, ${calls} calls, ${meetings} meetings`)
}