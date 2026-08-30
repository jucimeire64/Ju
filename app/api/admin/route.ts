import { NextRequest, NextResponse } from 'next/server'
import { and, desc, eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { pgTable, uuid, text, numeric, date, timestamp, integer } from 'drizzle-orm/pg-core'

const financialEntries = pgTable('admin_financial_entries', {
  id: uuid('id').defaultRandom().primaryKey(), type: text('type').notNull(), description: text('description').notNull(), category: text('category').notNull(), amount: numeric('amount').notNull(), status: text('status').notNull(), dueDate: date('due_date').notNull(), paidAt: timestamp('paid_at', { withTimezone: true }), counterparty: text('counterparty'), notes: text('notes'), createdAt: timestamp('created_at', { withTimezone: true }).notNull(), updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
})
const apiUsage = pgTable('admin_api_usage', { id: uuid('id').defaultRandom().primaryKey(), provider: text('provider').notNull(), endpoint: text('endpoint').notNull(), requests: integer('requests').notNull(), tokens: integer('tokens').notNull(), estimatedCost: numeric('estimated_cost').notNull(), periodStart: date('period_start').notNull(), periodEnd: date('period_end').notNull() })

async function requireAdmin(request: NextRequest) {
  const token = request.headers.get('x-user-token')
  if (!token) return null
  const result = await db.execute(sql`SELECT u.id, u.email, u.name, u.role FROM neon_auth.session s JOIN neon_auth."user" u ON u.id = s."userId" WHERE s.token = ${token} AND s."expiresAt" > now() LIMIT 1`)
  const user = result.rows[0] as { id: string; email: string; name: string; role: string } | undefined
  return user?.role?.toUpperCase() === 'ADMIN' ? user : null
}

export async function GET(request: NextRequest) {
  try {
    const user = await requireAdmin(request)
    if (!user) return NextResponse.json({ message: 'Acesso restrito à role ADMIN.' }, { status: 403 })
    const [financial, usage, users] = await Promise.all([
      db.select().from(financialEntries).orderBy(desc(financialEntries.dueDate)).limit(100),
      db.select().from(apiUsage).orderBy(desc(apiUsage.periodStart)).limit(100),
      db.execute(sql`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE banned = false)::int AS active FROM neon_auth."user"`),
    ])
    const totals = await db.execute(sql`SELECT COALESCE(SUM(amount) FILTER (WHERE type = 'receivable' AND status = 'paid'), 0)::numeric AS received, COALESCE(SUM(amount) FILTER (WHERE type = 'payable' AND status IN ('pending','overdue')), 0)::numeric AS payable FROM public.admin_financial_entries`)
    const calls = await db.execute(sql`SELECT COALESCE(SUM(requests), 0)::int AS requests, COALESCE(SUM(tokens), 0)::bigint AS tokens, COALESCE(SUM(estimated_cost), 0)::numeric AS cost FROM public.admin_api_usage`)
    return NextResponse.json({ financial, usage, clients: users.rows[0], totals: totals.rows[0], api: calls.rows[0] })
  } catch (error) {
    console.error('[v0] Admin GET failed', error)
    return NextResponse.json({ message: 'Não foi possível carregar os dados administrativos.' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const user = await requireAdmin(request)
    if (!user) return NextResponse.json({ message: 'Acesso restrito à role ADMIN.' }, { status: 403 })
    const body = await request.json()
    if (!body.id) return NextResponse.json({ message: 'ID obrigatório.' }, { status: 400 })
    const [entry] = await db.update(financialEntries).set({ ...(body.status ? { status: body.status } : {}), ...(body.paidAt ? { paidAt: new Date(body.paidAt) } : {}), ...(body.amount ? { amount: String(body.amount) } : {}), ...(body.description ? { description: String(body.description).trim() } : {}), updatedAt: new Date() }).where(eq(financialEntries.id, body.id)).returning()
    return entry ? NextResponse.json(entry) : NextResponse.json({ message: 'Lançamento não encontrado.' }, { status: 404 })
  } catch (error) {
    console.error('[v0] Admin PATCH failed', error)
    return NextResponse.json({ message: 'Não foi possível atualizar o lançamento.' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await requireAdmin(request)
    if (!user) return NextResponse.json({ message: 'Acesso restrito à role ADMIN.' }, { status: 403 })
    const id = new URL(request.url).searchParams.get('id')
    if (!id) return NextResponse.json({ message: 'ID obrigatório.' }, { status: 400 })
    await db.delete(financialEntries).where(eq(financialEntries.id, id))
    return new NextResponse(null, { status: 204 })
  } catch (error) {
    console.error('[v0] Admin DELETE failed', error)
    return NextResponse.json({ message: 'Não foi possível excluir o lançamento.' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAdmin(request)
    if (!user) return NextResponse.json({ message: 'Acesso restrito à role ADMIN.' }, { status: 403 })
    const body = await request.json()
    if (!['receivable', 'payable'].includes(body.type) || !body.description || !body.amount || !body.dueDate) return NextResponse.json({ message: 'Tipo, descrição, valor e vencimento são obrigatórios.' }, { status: 400 })
    const [entry] = await db.insert(financialEntries).values({ type: body.type, description: String(body.description).trim(), category: String(body.category || 'Geral'), amount: String(body.amount), status: body.status || 'pending', dueDate: body.dueDate, counterparty: body.counterparty || null, notes: body.notes || null, createdAt: new Date(), updatedAt: new Date() }).returning()
    return NextResponse.json(entry, { status: 201 })
  } catch (error) {
    console.error('[v0] Admin POST failed', error)
    return NextResponse.json({ message: 'Não foi possível criar o lançamento.' }, { status: 500 })
  }
}
