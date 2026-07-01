import { prisma } from '../db/prisma'

export async function calculateHealthScore(tenantId: string) {
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)

  const [
    totalDeals,
    dealsWithValue,
    dealsWithOwner,
    totalContacts,
    contactsWithEmail,
    contactsRecentActivity,
    totalCompanies,
    companiesWithIndustry
  ] = await Promise.all([
    prisma.deal.count({ where: { tenantId } }),
    prisma.deal.count({ where: { tenantId, value: { gt: 0 } } }),
    prisma.deal.count({ where: { tenantId, ownerId: { not: null } } }),
    prisma.contact.count({ where: { tenantId } }),
    prisma.contact.count({ where: { tenantId, email: { not: null } } }),
    prisma.contact.count({ where: { tenantId, lastActivityAt: { gte: thirtyDaysAgo } } }),
    prisma.company.count({ where: { tenantId } }),
    prisma.company.count({ where: { tenantId, industry: { not: null } } }),
  ])

  const scores = {
    dealsWithValue:     totalDeals > 0 ? Math.round((dealsWithValue / totalDeals) * 100) : 0,
    dealsWithOwner:     totalDeals > 0 ? Math.round((dealsWithOwner / totalDeals) * 100) : 0,
    contactsWithEmail:  totalContacts > 0 ? Math.round((contactsWithEmail / totalContacts) * 100) : 0,
    contactsActive:     totalContacts > 0 ? Math.round((contactsRecentActivity / totalContacts) * 100) : 0,
    companiesWithData:  totalCompanies > 0 ? Math.round((companiesWithIndustry / totalCompanies) * 100) : 0,
  }

  const overall = Math.round(Object.values(scores).reduce((a, b) => a + b, 0) / Object.keys(scores).length)

  const recommendations = []
  if (scores.dealsWithValue < 70) recommendations.push('Add deal values to improve revenue forecasting')
  if (scores.dealsWithOwner < 80) recommendations.push('Assign owners to all deals for better accountability')
  if (scores.contactsWithEmail < 80) recommendations.push('Add email addresses to contacts for outreach')
  if (scores.contactsActive < 30) recommendations.push('Many contacts have no recent activity — review and clean up')

  await prisma.tenantSettings.upsert({
    where: { tenantId },
    update: { dataHealthScore: overall },
    create: { tenantId, dataHealthScore: overall }
  })

  return {
    overall,
    scores,
    totals: { totalDeals, totalContacts, totalCompanies },
    recommendations
  }
}