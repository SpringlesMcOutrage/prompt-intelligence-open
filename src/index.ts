if (process.env.NODE_ENV !== 'production') {
  require('dotenv').config()
}
import express from 'express'
import authRouter from './api/auth'
import path from 'path'
import { scheduleSync, schedulePipedriveSync } from './jobs/syncQueue'
import { prisma } from './db/prisma'
import usersRouter from './api/users'
import { supabase } from './lib/supabase'


const app = express()
app.use(express.json())

app.get('/app', (req, res) => {
  res.sendFile(path.join(__dirname, '../src/public/app.html'))
})

app.get('/', (req, res, next) => {
  if (req.query.connected === 'true') {
    return res.redirect('/app?connected=true')
  }
  next()
})

app.use('/auth', authRouter)

app.get('/health', (_, res) => res.json({ status: 'ok' }))

app.post('/waitlist', async (req, res) => {
  const { email } = req.body
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Invalid email' })
  }
  const { error } = await supabase.from('waitlist').insert({ email })
  if (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Already on waitlist' })
    return res.status(500).json({ error: 'Failed to save email' })
  }
  res.json({ success: true })
})

const PORT = process.env.PORT || 3000
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`)
})

app.use(express.static(path.join(__dirname, '../src/public')))

async function startScheduledSyncs() {
  const integrations = await prisma.integration.findMany({
    where: { isActive: true }
  })

  for (const integration of integrations) {
    if (integration.provider === 'hubspot') {
      await scheduleSync(integration.tenantId)
    } else if (integration.provider === 'pipedrive') {
      await schedulePipedriveSync(integration.tenantId)
    }
  }

  console.log(`✓ Scheduled syncs for ${integrations.length} tenants`)
}



startScheduledSyncs()
app.use('/users', usersRouter)
app.use('/crm', authRouter)