import { Queue, Worker, Job } from 'bullmq'
import IORedis from 'ioredis'
import { fullSync } from '../crm/hubspot/sync'

const connection = new IORedis(process.env.REDIS_URL || 'redis://localhost:6379', {
  maxRetriesPerRequest: null
})

export const syncQueue = new Queue('crm-sync', { connection })

new Worker('crm-sync', async (job: Job) => {
  const { tenantId, provider } = job.data
  console.log(`Running ${provider || 'hubspot'} sync for tenant ${tenantId}...`)

  if (provider === 'pipedrive') {
    const { fullSyncPipedrive } = await import('../crm/pipedrive/sync')
    await fullSyncPipedrive(tenantId)
  } else if (provider === 'salesforce') {
    const { fullSyncSalesforce } = await import('../crm/salesforce/sync')
    await fullSyncSalesforce(tenantId)
  } else {
    await fullSync(tenantId)
  }
}, { connection })

export async function scheduleSync(tenantId: string) {
  await syncQueue.removeRepeatable('incremental-sync', {
    every: 15 * 60 * 1000,
    jobId: tenantId,
  })

  await syncQueue.add(
    'incremental-sync',
    { tenantId },
    {
      repeat: { every: 15 * 60 * 1000 },
      jobId: tenantId,
    }
  )

  console.log(`✓ Scheduled sync every 15min for tenant ${tenantId}`)
}

export async function schedulePipedriveSync(tenantId: string) {
  await syncQueue.removeRepeatable('pipedrive-sync', {
    every: 15 * 60 * 1000,
    jobId: `pipedrive_${tenantId}`,
  })

  await syncQueue.add(
    'pipedrive-sync',
    { tenantId, provider: 'pipedrive' },
    {
      repeat: { every: 15 * 60 * 1000 },
      jobId: `pipedrive_${tenantId}`,
    }
  )

  console.log(`✓ Scheduled Pipedrive sync every 15min for tenant ${tenantId}`)
}

export async function scheduleSalesforceSync(tenantId: string) {
  await syncQueue.add(
    'salesforce-sync',
    { tenantId, provider: 'salesforce' },
    {
      repeat: { every: 15 * 60 * 1000 },
      jobId: `salesforce_${tenantId}`,
    }
  )
  console.log(`✓ Scheduled Salesforce sync every 15min for tenant ${tenantId}`)
}