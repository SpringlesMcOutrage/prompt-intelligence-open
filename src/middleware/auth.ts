import { Request, Response, NextFunction } from 'express'
import { supabase } from '../lib/supabase'
import { prisma } from '../db/prisma'

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.replace('Bearer ', '')
  
  if (!token) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }

  const { data: { user }, error } = await supabase.auth.getUser(token)
  
  if (error || !user) {
    res.status(401).json({ error: 'Invalid token' })
    return
  }

  const dbUser = await prisma.user.findFirst({
    where: { email: user.email }
  })

  if (!dbUser) {
    res.status(401).json({ error: 'User not found' })
    return
  }

  req.user = dbUser
  next()
}