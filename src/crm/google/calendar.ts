import axios from 'axios'
import { prisma } from '../../db/prisma'

async function getAccessToken(tenantId: string): Promise<string> {
  const integration = await prisma.integration.findFirst({
    where: { tenantId, provider: 'google', isActive: true }
  })
  if (!integration) throw new Error('No Google integration found')

  const expiresIn5Min = new Date(Date.now() + 5 * 60 * 1000)
  if (!integration.tokenExpiry || integration.tokenExpiry < expiresIn5Min) {
    const res = await axios.post(
      'https://oauth2.googleapis.com/token',
      new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: integration.refreshToken!,
        client_id: process.env.GOOGLE_CLIENT_ID!,
        client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    )

    const { access_token, expires_in } = res.data

    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        accessToken: access_token,
        tokenExpiry: new Date(Date.now() + expires_in * 1000),
      }
    })

    return access_token
  }

  return integration.accessToken
}

export async function syncGoogleCalendar(tenantId: string) {
  console.log(`Syncing Google Calendar for tenant ${tenantId}...`)
  const token = await getAccessToken(tenantId)

  const timeMin = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
  const timeMax = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()

  const res = await axios.get('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
    headers: { Authorization: `Bearer ${token}` },
    params: {
      timeMin,
      timeMax,
      maxResults: 100,
      singleEvents: true,
      orderBy: 'startTime',
    }
  })

  const events = res.data.items || []
  let total = 0

  for (const event of events) {
    if (!event.start) continue

    const startTime = event.start.dateTime
      ? new Date(event.start.dateTime)
      : new Date(event.start.date)

    const endTime = event.end?.dateTime
      ? new Date(event.end.dateTime)
      : event.end?.date ? new Date(event.end.date) : null

    const duration = endTime
      ? Math.round((endTime.getTime() - startTime.getTime()) / 1000)
      : null

    await prisma.activity.upsert({
      where: {
        tenantId_crmSource_crmId: {
          tenantId,
          crmSource: 'google_calendar',
          crmId: event.id
        }
      },
      update: {
        type: 'meeting',
        subject: event.summary || 'No title',
        body: event.description || null,
        duration,
        occurredAt: startTime,
      },
      create: {
        tenantId,
        crmSource: 'google_calendar',
        crmId: event.id,
        type: 'meeting',
        subject: event.summary || 'No title',
        body: event.description || null,
        duration,
        occurredAt: startTime,
        ownerId: null,
      }
    })
    total++
  }

  console.log(`✓ Synced ${total} Google Calendar events`)
  return { events: total, raw: res.data.items }
}

export async function getUpcomingMeetings(tenantId: string) {
  const token = await getAccessToken(tenantId)

  const timeMin = new Date().toISOString()
  const timeMax = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()

  const res = await axios.get('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
    headers: { Authorization: `Bearer ${token}` },
    params: {
      timeMin,
      timeMax,
      maxResults: 20,
      singleEvents: true,
      orderBy: 'startTime',
    }
  })

  return res.data.items || []
}

export async function rescheduleMeeting(
  tenantId: string,
  eventId: string,
  newStartTime: string,
  newEndTime: string
) {
  const token = await getAccessToken(tenantId)

  const res = await axios.patch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events/${eventId}`,
    {
      start: { dateTime: newStartTime },
      end: { dateTime: newEndTime },
    },
    { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }
  )

  return res.data
}