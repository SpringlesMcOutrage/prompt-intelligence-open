import { Router, Request, Response } from 'express'
import { prisma } from '../db/prisma'
import { supabase } from '../lib/supabase'
import { requireAuth } from '../middleware/auth'

const router = Router()

router.post('/register', async (req: Request, res: Response) => {
  const { email, password, orgName } = req.body

  if (!email || !password || !orgName) {
    res.status(400).json({ error: 'email, password and orgName required' })
    return
  }

  try {
    const { data, error } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true
    })

    if (error || !data.user) {
      res.status(400).json({ error: error?.message || 'Failed to create user' })
      return
    }

    const tenant = await prisma.tenant.create({
      data: { name: orgName }
    })

    const user = await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email,
        name: email.split('@')[0],
        role: 'admin',
        authId: data.user.id
      }
    })

    res.json({ success: true, userId: user.id, tenantId: tenant.id })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/login', async (req: Request, res: Response) => {
  const { email, password } = req.body

  try {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })

    if (error || !data.session) {
      res.status(401).json({ error: error?.message || 'Login failed' })
      return
    }

    const user = await prisma.user.findFirst({
      where: { email },
      include: { tenant: true }
    })

    res.json({
      token: data.session.access_token,
      user: {
        id: user?.id,
        email: user?.email,
        name: user?.name,
        role: user?.role,
        tenantId: user?.tenantId,
        org: user?.tenant?.name
      }
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/invite', requireAuth, async (req: Request, res: Response) => {
  const { email, role = 'member' } = req.body
  const admin = req.user!
  
  if (admin.role !== 'admin') {
    res.status(403).json({ error: 'Only admins can invite users' })
    return
  }

  try {
    const { data, error } = await supabase.auth.admin.inviteUserByEmail(email, {
      redirectTo: `https://prompt-intelligence-production.up.railway.app/app?invited=true`
    })
        

    if (error) {
      res.status(400).json({ error: error.message })
      return
    }

    const user = await prisma.user.create({
      data: {
        tenantId: admin.tenantId,
        email,
        role,
        authId: data.user.id
      }
    })

    res.json({ success: true, userId: user.id })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/org/users', requireAuth, async (req: Request, res: Response) => {
  const users = await prisma.user.findMany({
    where: { tenantId: req.user!.tenantId },
    select: { id: true, email: true, name: true, role: true, createdAt: true }
  })
  res.json(users)
})

router.post('/set-password', async (req: Request, res: Response) => {
  const token = req.headers.authorization?.replace('Bearer ', '')
  const { password } = req.body

  if (!token || !password) {
    res.status(400).json({ error: 'Missing required fields' })
    return
  }

  try {
    const { data: { user }, error } = await supabase.auth.getUser(token)
    if (error || !user) { res.status(401).json({ error: 'Invalid token' }); return }

    await supabase.auth.admin.updateUserById(user.id, { password })

    const dbUser = await prisma.user.findFirst({ where: { email: user.email! }, include: { tenant: true } })
    if (!dbUser) { res.status(404).json({ error: 'User not found' }); return }

    res.json({
      token,
      user: {
        id: dbUser.id,
        email: dbUser.email,
        name: dbUser.name,
        role: dbUser.role,
        tenantId: dbUser.tenantId,
        org: (dbUser as any).tenant?.name
      }
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/me-by-token', async (req: Request, res: Response) => {
  const token = req.headers.authorization?.replace('Bearer ', '')
  if (!token) { res.status(401).json({ error: 'No token' }); return }

  try {
    const { data: { user }, error } = await supabase.auth.getUser(token)
    if (error || !user) { res.status(401).json({ error: 'Invalid token' }); return }

    const dbUser = await prisma.user.findFirst({
      where: { email: user.email! },
      include: { tenant: true }
    })

    if (!dbUser) { res.json({ needsPassword: true }); return }

    res.json({
      user: {
        id: dbUser.id,
        email: dbUser.email,
        name: dbUser.name,
        role: dbUser.role,
        tenantId: dbUser.tenantId,
        org: (dbUser as any).tenant?.name
      }
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/me', requireAuth, async (req: Request, res: Response) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    include: { tenant: true }
  })
  res.json(user)
})

router.delete('/:userId', requireAuth, async (req: Request, res: Response) => {
  const admin = req.user!
  const userId = req.params.userId as string
  const id = userId as string
  const user = await prisma.user.findUnique({ where: { id } })

  if (admin.role !== 'admin') {
    res.status(403).json({ error: 'Only admins can delete users' })
    return
  }

  if (admin.id === userId) {
    res.status(400).json({ error: 'Cannot delete yourself' })
    return
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: userId } })

    if (!user || user.tenantId !== admin.tenantId) {
      res.status(404).json({ error: 'User not found' })
      return
    }

    if (user.authId) {
      await supabase.auth.admin.deleteUser(user.authId)
    }
    await prisma.user.delete({ where: { id } })

    res.json({ success: true })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

export default router