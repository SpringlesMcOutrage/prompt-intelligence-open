import axios from 'axios'
import { prisma } from '../../db/prisma'

async function getAccessToken(tenantId: string): Promise<{ token: string; instanceUrl: string }> {
  const integration = await prisma.integration.findFirst({
    where: { tenantId, provider: 'salesforce', isActive: true }
  })
  if (!integration) throw new Error('No Salesforce integration found')

  const expiresIn5Min = new Date(Date.now() + 5 * 60 * 1000)
  if (!integration.tokenExpiry || integration.tokenExpiry < expiresIn5Min) {
    console.log('Refreshing Salesforce token...')

    const res = await axios.post(
      'https://login.salesforce.com/services/oauth2/token',
      new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: integration.refreshToken!,
        client_id: process.env.SALESFORCE_CLIENT_ID!,
        client_secret: process.env.SALESFORCE_CLIENT_SECRET!,
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    )

    const { access_token, instance_url } = res.data

    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        accessToken: access_token,
        instanceUrl: instance_url || integration.instanceUrl,
        tokenExpiry: new Date(Date.now() + 2 * 60 * 60 * 1000),
      }
    })

    return { token: access_token, instanceUrl: instance_url || integration.instanceUrl! }
  }

  return { token: integration.accessToken, instanceUrl: integration.instanceUrl! }
}

function soql(instanceUrl: string, query: string, token: string) {
  return axios.get(`${instanceUrl}/services/data/v59.0/query`, {
    headers: { Authorization: `Bearer ${token}` },
    params: { q: query }
  })
}

async function queryAll(instanceUrl: string, token: string, query: string): Promise<any[]> {
  let url = `${instanceUrl}/services/data/v59.0/query?q=${encodeURIComponent(query)}`
  const records: any[] = []

  while (url) {
    const res = await axios.get(url, {
      headers: { Authorization: `Bearer ${token}` }
    })
    records.push(...(res.data.records || []))
    url = res.data.nextRecordsUrl
      ? `${instanceUrl}${res.data.nextRecordsUrl}`
      : ''
  }

  return records
}

async function syncContacts(tenantId: string, token: string, instanceUrl: string) {
  const records = await queryAll(instanceUrl, token, `SELECT Id, FirstName, LastName, Email, Phone, MobilePhone, Title, Department, AccountId, OwnerId, LeadSource, LastActivityDate, LastModifiedDate, CreatedDate FROM Contact ORDER BY LastModifiedDate DESC`)

  let total = 0
  for (const c of records) {
    await prisma.contact.upsert({
      where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'salesforce', crmId: c.Id } },
      update: {
        firstName: c.FirstName,
        lastName: c.LastName,
        email: c.Email,
        phone: c.Phone,
        mobilePhone: c.MobilePhone,
        jobTitle: c.Title,
        department: c.Department,
        ownerId: c.OwnerId,
        leadSource: c.LeadSource,
        lastActivityAt: c.LastActivityDate ? new Date(c.LastActivityDate) : null,
        crmUpdatedAt: c.LastModifiedDate ? new Date(c.LastModifiedDate) : null,
      },
      create: {
        tenantId,
        crmSource: 'salesforce',
        crmId: c.Id,
        firstName: c.FirstName,
        lastName: c.LastName,
        email: c.Email,
        phone: c.Phone,
        mobilePhone: c.MobilePhone,
        jobTitle: c.Title,
        department: c.Department,
        ownerId: c.OwnerId,
        leadSource: c.LeadSource,
        lastActivityAt: c.LastActivityDate ? new Date(c.LastActivityDate) : null,
        crmCreatedAt: c.CreatedDate ? new Date(c.CreatedDate) : null,
        crmUpdatedAt: c.LastModifiedDate ? new Date(c.LastModifiedDate) : null,
      }
    })
    total++
  }

  console.log(`✓ Synced ${total} Salesforce contacts`)
  return total
}

async function syncAccounts(tenantId: string, token: string, instanceUrl: string) {
  const records = await queryAll(instanceUrl, token, `SELECT Id, Name, Website, Phone, Industry, NumberOfEmployees, AnnualRevenue, BillingCountry, BillingCity, Description, OwnerId, LastModifiedDate, CreatedDate FROM Account ORDER BY LastModifiedDate DESC`)

  let total = 0
  for (const a of records) {
    await prisma.company.upsert({
      where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'salesforce', crmId: a.Id } },
      update: {
        name: a.Name || 'Unknown',
        website: a.Website,
        phone: a.Phone,
        industry: a.Industry,
        size: a.NumberOfEmployees ? String(a.NumberOfEmployees) : null,
        revenue: a.AnnualRevenue || null,
        country: a.BillingCountry,
        city: a.BillingCity,
        description: a.Description,
        ownerId: a.OwnerId,
        crmUpdatedAt: a.LastModifiedDate ? new Date(a.LastModifiedDate) : null,
      },
      create: {
        tenantId,
        crmSource: 'salesforce',
        crmId: a.Id,
        name: a.Name || 'Unknown',
        website: a.Website,
        phone: a.Phone,
        industry: a.Industry,
        size: a.NumberOfEmployees ? String(a.NumberOfEmployees) : null,
        revenue: a.AnnualRevenue || null,
        country: a.BillingCountry,
        city: a.BillingCity,
        description: a.Description,
        ownerId: a.OwnerId,
        crmCreatedAt: a.CreatedDate ? new Date(a.CreatedDate) : null,
        crmUpdatedAt: a.LastModifiedDate ? new Date(a.LastModifiedDate) : null,
      }
    })
    total++
  }

  console.log(`✓ Synced ${total} Salesforce accounts`)
  return total
}

async function syncOpportunities(tenantId: string, token: string, instanceUrl: string) {
  const records = await queryAll(instanceUrl, token, `SELECT Id, Name, StageName, Amount, Probability, OwnerId, AccountId, CloseDate, LastActivityDate, ForecastCategory, LeadSource, IsWon, IsClosed, LastModifiedDate, CreatedDate FROM Opportunity ORDER BY LastModifiedDate DESC`)
  let total = 0
  for (const o of records) {
    let dbCompanyId = null
    if (o.AccountId) {
      const company = await prisma.company.findFirst({
        where: { tenantId, crmId: o.AccountId }
      })
      dbCompanyId = company?.id || null
    }

    await prisma.deal.upsert({
      where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'salesforce', crmId: o.Id } },
      update: {
        title: o.Name,
        stage: o.StageName,
        value: o.Amount || null,
        currency: 'USD',
        probability: o.Probability || null,
        ownerId: null,
        companyId: dbCompanyId,
        expectedCloseAt: o.CloseDate ? new Date(o.CloseDate) : null,
        lastActivityAt: o.LastActivityDate ? new Date(o.LastActivityDate) : null,
        forecastCategory: o.ForecastCategory,
        isWon: o.IsWon,
        isLost: o.IsClosed && !o.IsWon,
        crmUpdatedAt: o.LastModifiedDate ? new Date(o.LastModifiedDate) : null,
      },
      create: {
        tenantId,
        crmSource: 'salesforce',
        crmId: o.Id,
        title: o.Name,
        stage: o.StageName,
        value: o.Amount || null,
        currency: 'USD',
        probability: o.Probability || null,
        ownerId: null,
        companyId: dbCompanyId,
        expectedCloseAt: o.CloseDate ? new Date(o.CloseDate) : null,
        lastActivityAt: o.LastActivityDate ? new Date(o.LastActivityDate) : null,
        forecastCategory: o.ForecastCategory,
        isWon: o.IsWon,
        isLost: o.IsClosed && !o.IsWon,
        crmCreatedAt: o.CreatedDate ? new Date(o.CreatedDate) : null,
        crmUpdatedAt: o.LastModifiedDate ? new Date(o.LastModifiedDate) : null,
      }
    })
    total++
  }

  console.log(`✓ Synced ${total} Salesforce opportunities`)
  return total
}

async function syncTasks(tenantId: string, token: string, instanceUrl: string) {
  const records = await queryAll(instanceUrl, token, `SELECT Id, Subject, Description, Status, Priority, OwnerId, WhoId, WhatId, ActivityDate, LastModifiedDate, CreatedDate FROM Task ORDER BY LastModifiedDate DESC`)
  let total = 0
  for (const t of records) {
    let dbDealId = null
    let dbContactId = null

    if (t.WhatId?.startsWith('006')) {
      const deal = await prisma.deal.findFirst({ where: { tenantId, crmId: t.WhatId } })
      dbDealId = deal?.id || null
    }

    if (t.WhoId?.startsWith('003')) {
      const contact = await prisma.contact.findFirst({ where: { tenantId, crmId: t.WhoId } })
      dbContactId = contact?.id || null
    }

    await prisma.task.upsert({
      where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'salesforce', crmId: t.Id } },
      update: {
        title: t.Subject || 'Untitled',
        body: t.Description,
        status: t.Status === 'Completed' ? 'completed' : 'open',
        priority: t.Priority?.toLowerCase() || 'medium',
        type: 'follow_up',
        dueAt: t.ActivityDate ? new Date(t.ActivityDate) : null,
        dealId: dbDealId,
        contactId: dbContactId,
        ownerId: null,
      },
      create: {
        tenantId,
        crmSource: 'salesforce',
        crmId: t.Id,
        title: t.Subject || 'Untitled',
        body: t.Description,
        status: t.Status === 'Completed' ? 'completed' : 'open',
        priority: t.Priority?.toLowerCase() || 'medium',
        type: 'follow_up',
        dueAt: t.ActivityDate ? new Date(t.ActivityDate) : null,
        dealId: dbDealId,
        contactId: dbContactId,
        ownerId: null,
      }
    })
    total++
  }

  console.log(`✓ Synced ${total} Salesforce tasks`)
  return total
}

async function syncEvents(tenantId: string, token: string, instanceUrl: string) {
  const records = await queryAll(instanceUrl, token, `SELECT Id, Subject, Description, OwnerId, WhoId, WhatId, StartDateTime, EndDateTime, DurationInMinutes, LastModifiedDate, CreatedDate FROM Event ORDER BY LastModifiedDate DESC`)

  let total = 0
  for (const e of records) {
    let dbDealId = null
    let dbContactId = null

    if (e.WhatId?.startsWith('006')) {
      const deal = await prisma.deal.findFirst({ where: { tenantId, crmId: e.WhatId } })
      dbDealId = deal?.id || null
    }

    if (e.WhoId?.startsWith('003')) {
      const contact = await prisma.contact.findFirst({ where: { tenantId, crmId: e.WhoId } })
      dbContactId = contact?.id || null
    }

    await prisma.activity.upsert({
      where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'salesforce', crmId: e.Id } },
      update: {
        type: 'meeting',
        subject: e.Subject,
        body: e.Description,
        duration: e.DurationInMinutes ? e.DurationInMinutes * 60 : null,
        dealId: dbDealId,
        contactId: dbContactId,
        ownerId: e.OwnerId,
        occurredAt: e.StartDateTime ? new Date(e.StartDateTime) : new Date(),
      },
      create: {
        tenantId,
        crmSource: 'salesforce',
        crmId: e.Id,
        type: 'meeting',
        subject: e.Subject,
        body: e.Description,
        duration: e.DurationInMinutes ? e.DurationInMinutes * 60 : null,
        dealId: dbDealId,
        contactId: dbContactId,
        ownerId: e.OwnerId,
        occurredAt: e.StartDateTime ? new Date(e.StartDateTime) : new Date(),
      }
    })
    total++
  }

  console.log(`✓ Synced ${total} Salesforce events`)
  return total
}

async function syncNotes(tenantId: string, token: string, instanceUrl: string) {
  const records = await queryAll(instanceUrl, token, `SELECT Id, Title, Body, OwnerId, ParentId, LastModifiedDate, CreatedDate FROM Note ORDER BY LastModifiedDate DESC`)

  let total = 0
  for (const n of records) {
    let dbDealId = null
    let dbContactId = null

    if (n.ParentId?.startsWith('006')) {
      const deal = await prisma.deal.findFirst({ where: { tenantId, crmId: n.ParentId } })
      dbDealId = deal?.id || null
    }

    if (n.ParentId?.startsWith('003')) {
      const contact = await prisma.contact.findFirst({ where: { tenantId, crmId: n.ParentId } })
      dbContactId = contact?.id || null
    }

    await prisma.note.upsert({
      where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'salesforce', crmId: n.Id } },
      update: {
        body: `${n.Title ? n.Title + ': ' : ''}${n.Body || ''}`,
        dealId: dbDealId,
        contactId: dbContactId,
        ownerId: n.OwnerId,
      },
      create: {
        tenantId,
        crmSource: 'salesforce',
        crmId: n.Id,
        body: `${n.Title ? n.Title + ': ' : ''}${n.Body || ''}`,
        dealId: dbDealId,
        contactId: dbContactId,
        ownerId: n.OwnerId,
      }
    })
    total++
  }

  console.log(`✓ Synced ${total} Salesforce notes`)
  return total
}

async function syncLeads(tenantId: string, token: string, instanceUrl: string) {
  const records = await queryAll(instanceUrl, token, `SELECT Id, FirstName, LastName, Email, Phone, MobilePhone, Title, Company, LeadSource, Status, OwnerId, LastActivityDate, LastModifiedDate, CreatedDate, IsConverted FROM Lead WHERE IsConverted = false ORDER BY LastModifiedDate DESC`)

  let total = 0
  for (const l of records) {
    await prisma.contact.upsert({
      where: { tenantId_crmSource_crmId: { tenantId, crmSource: 'salesforce', crmId: `lead_${l.Id}` } },
      update: {
        firstName: l.FirstName,
        lastName: l.LastName,
        email: l.Email,
        phone: l.Phone,
        mobilePhone: l.MobilePhone,
        jobTitle: l.Title,
        leadSource: l.LeadSource,
        lifecycleStage: 'lead',
        ownerId: l.OwnerId,
        lastActivityAt: l.LastActivityDate ? new Date(l.LastActivityDate) : null,
        crmUpdatedAt: l.LastModifiedDate ? new Date(l.LastModifiedDate) : null,
      },
      create: {
        tenantId,
        crmSource: 'salesforce',
        crmId: `lead_${l.Id}`,
        firstName: l.FirstName,
        lastName: l.LastName,
        email: l.Email,
        phone: l.Phone,
        mobilePhone: l.MobilePhone,
        jobTitle: l.Title,
        leadSource: l.LeadSource,
        lifecycleStage: 'lead',
        ownerId: l.OwnerId,
        lastActivityAt: l.LastActivityDate ? new Date(l.LastActivityDate) : null,
        crmCreatedAt: l.CreatedDate ? new Date(l.CreatedDate) : null,
        crmUpdatedAt: l.LastModifiedDate ? new Date(l.LastModifiedDate) : null,
      }
    })
    total++
  }

  console.log(`✓ Synced ${total} Salesforce leads`)
  return total
}

export async function fullSyncSalesforce(tenantId: string) {
  console.log(`Starting Salesforce full sync for tenant ${tenantId}...`)
  const { token, instanceUrl } = await getAccessToken(tenantId)

  const [contacts, accounts] = await Promise.all([
    syncContacts(tenantId, token, instanceUrl),
    syncAccounts(tenantId, token, instanceUrl),
  ])

  console.log('Starting opportunities sync...')
  const opportunities = await syncOpportunities(tenantId, token, instanceUrl).catch(err => {
    console.error('Opportunities sync failed:', err.response?.data || err.message)
    return 0
  })

  console.log('Starting tasks sync...')
  const tasks = await syncTasks(tenantId, token, instanceUrl).catch(err => {
    console.error('Tasks sync failed:', err.response?.data || err.message)
    return 0
  })

  console.log('Starting events sync...')
  const events = await syncEvents(tenantId, token, instanceUrl).catch(err => {
    console.error('Events sync failed:', err.response?.data || err.message)
    return 0
  })

  console.log('Starting notes sync...')
  const notes = await syncNotes(tenantId, token, instanceUrl).catch(err => {
    console.error('Notes sync failed:', err.response?.data || err.message)
    return 0
  })

  console.log('Starting leads sync...')
  const leads = await syncLeads(tenantId, token, instanceUrl).catch(err => {
    console.error('Leads sync failed:', err.response?.data || err.message)
    return 0
  })

  const total = contacts + accounts + opportunities + tasks + events + notes + leads

  await prisma.syncLog.create({
    data: {
      tenantId,
      provider: 'salesforce',
      entity: 'full',
      status: 'success',
      recordsTotal: total,
      recordsSynced: total,
      startedAt: new Date(),
      completedAt: new Date(),
    }
  })

  console.log(`✓ Salesforce sync complete: ${opportunities} deals, ${contacts} contacts, ${accounts} accounts, ${tasks} tasks, ${events} events, ${notes} notes, ${leads} leads`)
}