import type { ToolContext, ToolDefinition } from '../../modules/agent-door/index.ts'
import type { Bindings } from '../../auth.server'
import { sha256Hex } from '../core'
import { Input } from '../input'
import { applyIntervalProposal, intervalProposal } from '../proposals'
import { nativeCall } from './native'
import { object, text } from './records'

export function intervalTools(env: Bindings): ToolDefinition[] {
  const resolve = (args: Record<string, unknown>, ctx: ToolContext, checkSource = false) => nativeCall(env, ctx,
    actor => intervalProposal(env, actor, String(args.proposal), String(args.hash), checkSource))
  return [{
    name: 'gasket.proposals.apply_interval',
    title: 'Change the PM interval',
    description: 'Submit an exact saved PM interval proposal to company policy. An independent maintenance lead or owner must approve before cadence changes. Issued work and the next promised occurrence are preserved.',
    scope: 'proposal.decide', readOnly: false, classes: ['commitment'],
    clauses: ['AGENT-003', 'SURFACE-001', 'SURFACE-002', 'SURFACE-003', 'SURFACE-006'],
    inputSchema: object({ proposal: { ...text, maxLength: 100 }, hash: { ...text, pattern: '^[a-f0-9]{64}$' } }),
    outputSchema: object({ id: text, status: { type: 'string', enum: ['pending', 'approved'] }, result: { type: ['string', 'null'] } }),
    async classify(args, ctx, completed) {
      await resolve(args, ctx, !completed && !ctx.approvers.length)
      return [{ class: 'commitment', facts: { measure: 0, currency: 'USD', counterparty: 'internal' } }]
    },
    async target(args, ctx) {
      const { basis } = await resolve(args, ctx)
      return { kind: 'schedule', id: basis.schedule.id }
    },
    async summary(args, ctx) {
      const { proposal, payload, basis } = await resolve(args, ctx, Boolean(ctx.approvers.length))
      const { schedule, change, citations } = basis
      const cadence = (days: number | null, units: string | null) =>
        [days === null ? null : `every ${days} days`, units === null ? null : `every ${units} meter units`].filter(Boolean).join(' / ')
      return { target: { id: schedule.id, name: schedule.title }, items: [
        `Proposal ${proposal.id} · payload SHA-256 ${proposal.payload_hash}`,
        proposal.reasoning,
        `Schedule revision ${schedule.revision}: ${cadence(change.fromDays, change.fromUnits)} → ${cadence(change.toDays, change.toUnits)}`,
        `Evidence ${basis.from} through ${basis.to} (${basis.window.zone}); source SHA-256 ${await sha256Hex(proposal.basis_json)}`,
        ...basis.assets.map(asset => `${asset.tag} ${asset.name} (${asset.role}): ${asset.failures} failures, ${asset.operatingHours ?? 'unknown'} operating hours, ${asset.downtimeMinutes} downtime minutes, ${asset.completedPMs} completed PMs, ${asset.latePMs} late PMs, actual cost ${asset.actualCostCents === null ? 'unknown' : `USD ${(asset.actualCostCents / 100).toFixed(2)}`}`),
        ...Object.entries(citations).flatMap(([kind, ids]) => Array.isArray(ids) && ids.length ? [`Source ${kind}: ${ids.join(', ')}`] : []),
        ...basis.uncertainty,
        basis.expectedEffect,
        ...basis.limits.map(limit => `${limit.source.toUpperCase()} r${limit.revision}: ${limit.reference} · bounds ${[limit.min_days === null ? null : `${limit.min_days}–${limit.max_days} days`, limit.min_units === null ? null : `${limit.min_units}–${limit.max_units} meter units`].filter(Boolean).join(' / ')}`),
        `Rollback plan: ${payload.rollbackPlan}`,
        ...(payload.rollbackOf ? [`Restores the cadence from proposal ${payload.rollbackOf}`] : []),
        'Issued work and the next promised occurrence keep their existing due points.',
      ] }
    },
    async run(args, ctx) {
      return { result: await nativeCall(env, ctx, actor => applyIntervalProposal(env, actor, Input.of(args)), true) }
    },
  }]
}
