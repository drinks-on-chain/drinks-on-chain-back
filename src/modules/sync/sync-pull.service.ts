import { Inject, Injectable } from '@nestjs/common';
import {
  LotAttachment,
  LotStageEnum,
  Prisma,
  TankStatusEnum,
} from '@prisma/client';
import { AppException } from '@shared/exceptions/app.exception';
import { ErrorCode } from '@shared/exceptions/error-codes';
import type { AuthenticatedUser } from '@shared/decorators/current-user.decorator';
import { PrismaService } from '@shared/prisma/prisma.service';
import {
  HARVEST_INCLUDE,
  HarvestBatchesService,
  toDecisionView,
  toMaturityView,
} from '@modules/harvest-batches/harvest-batches.service';
import { markRows } from '@modules/lots/correction-marks';
import { TERMINAL_STAGES } from '@modules/lots/domain/lot-stage';
import { parseLotRules } from '@modules/lots/domain/lot-rules';
import { ACTIVE_TANK_STATUSES } from '@modules/lots/domain/tank-transitions';
import {
  LOT_VIEW_INCLUDE,
  lotLocks,
  toLotSummary,
} from '@modules/lots/lot-view';
import { TANK_VOLUME_INCLUDE, toTankViews } from '@modules/lots/tank-view';
import { actorOf, resolveTraceActors } from '@modules/lots/trace-actors';
import { actorMembership, dbClock } from '@modules/lots/trace-db';
import { TraceInsightsService } from '@modules/lots/views/trace-insights.service';
import { settingEntry } from '@modules/settings/settings.catalog';
import { resolveSettingsFromDatabase } from '@modules/settings/settings.resolve';
import { TerroirsService } from '@modules/terroirs/terroirs.service';
import { MaturitySamplesService } from '@modules/maturity-samples/maturity-samples.service';
import { provenanceByIds, ProvenanceView } from '@modules/lots/provenance';
import type {
  SyncAlertsDto,
  SyncAttachmentDto,
  SyncCatalogsDto,
  SyncPullQueryDto,
  SyncPullResponseDto,
} from './dto/sync-pull.dto';
import {
  decodeSyncCursor,
  encodeSyncCursor,
  SYNC_CURSOR_VERSION,
  SyncCursorState,
} from './sync-cursor';
import {
  DEFAULT_SYNC_PAGE_LIMIT,
  SYNC_SETTINGS,
  SyncSettings,
} from './sync.config';

const DAY_MS = 24 * 3600 * 1000;
const NON_TERMINAL = { notIn: [...TERMINAL_STAGES] as LotStageEnum[] };
const ACTIVE_TANKS = { in: [...ACTIVE_TANK_STATUSES] as TankStatusEnum[] };
/** Roles que en el lote solo ven los adjuntos que subieron (§14). */
const OWN_ATTACHMENTS_ONLY = new Set(['AGRONOMIST', 'OPERATOR']);
/** Ajustes inmediatos que la app necesita para validar en local (B-16). */
const SYNC_SETTING_KEYS = [
  'trazabilidad.fitosanitario.dictamenPorOtraPersona',
  'trazabilidad.fitosanitario.maxCuarentenasSeguidas',
  'trazabilidad.fitosanitario.horasAvisoCuarentena',
];
const MAX_ADDITIVES = 100;

type ChangeKey = keyof SyncPullResponseDto['changes'];

/** Lo que cada tipo necesita para leer su página. */
interface PhaseContext {
  wineryId: string;
  today: string;
  now: Date;
  /** `updated_at >=` de esta pasada; `null` en la descarga inicial. */
  since: Date | null;
  /** Membresía propia si el rol solo ve sus adjuntos del lote. */
  ownMembershipId: string | null | undefined;
}

interface Keyed {
  id: string;
  updatedAt: Date;
}

interface PhaseResult {
  items: unknown[];
  rows: Keyed[];
}

/** Página `(updated_at, id) > after` desde `since`, en orden estable. */
function keyset(ctx: PhaseContext, after: SyncCursorState['after']) {
  const conditions: object[] = [];
  if (ctx.since) conditions.push({ updatedAt: { gte: ctx.since } });
  if (after) {
    const t = new Date(after.updatedAt);
    conditions.push({
      OR: [{ updatedAt: { gt: t } }, { updatedAt: t, id: { gt: after.id } }],
    });
  }
  return conditions;
}

const ORDER = [{ updatedAt: 'asc' as const }, { id: 'asc' as const }];

/**
 * Descarga incremental de la app móvil (B-02): los cambios de la bodega
 * activa desde un cursor, en páginas pequeñas y reanudables. Recorre los tipos
 * en un orden fijo (parcelas → lotes → pesajes → madurez → dictámenes →
 * tanques → lecturas → tratamientos → adjuntos → muestreos de madurez) por conjunto de claves
 * `(updated_at, id)`, con la marca de agua de la pasada menos un solapamiento.
 * Cada elemento sale con el mismo mapper que su endpoint de lectura.
 */
@Injectable()
export class SyncPullService {
  private readonly phases: {
    key: ChangeKey;
    read: (
      ctx: PhaseContext,
      after: SyncCursorState['after'],
      take: number,
    ) => Promise<PhaseResult>;
  }[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly terroirs: TerroirsService,
    private readonly harvests: HarvestBatchesService,
    private readonly insights: TraceInsightsService,
    private readonly samples: MaturitySamplesService,
    @Inject(SYNC_SETTINGS) private readonly settings: SyncSettings,
  ) {
    this.phases = [
      { key: 'terroirs', read: (c, a, n) => this.readTerroirs(c, a, n) },
      { key: 'lots', read: (c, a, n) => this.readLots(c, a, n) },
      { key: 'harvestBatches', read: (c, a, n) => this.readHarvests(c, a, n) },
      {
        key: 'maturityAnalyses',
        read: (c, a, n) => this.readMaturity(c, a, n),
      },
      { key: 'phytoDecisions', read: (c, a, n) => this.readPhyto(c, a, n) },
      { key: 'fermentationTanks', read: (c, a, n) => this.readTanks(c, a, n) },
      { key: 'fermentationLogs', read: (c, a, n) => this.readLogs(c, a, n) },
      {
        key: 'enologicalTreatments',
        read: (c, a, n) => this.readTreatments(c, a, n),
      },
      {
        key: 'lotAttachments',
        read: (c, a, n) => this.readAttachments(c, a, n),
      },
      // B-15. Al final: los cursores ya emitidos guardan la posición del tipo
      // por su índice y siguen apuntando al mismo tipo
      {
        key: 'maturitySamples',
        read: (c, a, n) => this.readMaturitySamples(c, a, n),
      },
    ];
  }

  async pull(
    user: AuthenticatedUser,
    wineryId: string | undefined,
    query: SyncPullQueryDto,
  ): Promise<SyncPullResponseDto> {
    if (!wineryId || user.organizationType !== 'WINERY' || !user.role) {
      throw new AppException(
        403,
        ErrorCode.AUTH_INSUFFICIENT_PERMISSIONS,
        'La descarga es solo para el personal de una bodega',
      );
    }
    const clock = await dbClock(this.prisma);
    const who = { wineryId, userId: user.id, role: user.role };
    const state: SyncCursorState = query.cursor
      ? decodeSyncCursor(
          query.cursor,
          this.settings.cursorSecret,
          who,
          clock.now.getTime(),
        )
      : {
          v: SYNC_CURSOR_VERSION,
          ...who,
          since: null,
          mark: clock.now.toISOString(),
          phase: 0,
          after: null,
          iat: clock.now.getTime(),
        };
    // Una pasada empieza en el primer tipo sin posición: fija su marca de agua
    const passStart = state.phase === 0 && state.after === null;
    const mark = passStart
      ? new Date(
          clock.now.getTime() - this.settings.overlapSeconds * 1000,
        ).toISOString()
      : state.mark;

    const ctx: PhaseContext = {
      wineryId,
      today: clock.today,
      now: clock.now,
      since: state.since ? new Date(state.since) : null,
      ownMembershipId: OWN_ATTACHMENTS_ONLY.has(user.role)
        ? ((await actorMembership(this.prisma, user.id, wineryId))?.id ?? null)
        : undefined,
    };

    const changes = Object.fromEntries(
      this.phases.map((p) => [p.key, [] as unknown[]]),
    ) as unknown as SyncPullResponseDto['changes'];
    let remaining = query.limit ?? DEFAULT_SYNC_PAGE_LIMIT;
    let phase = Math.min(state.phase, this.phases.length);
    let after = state.after;
    while (phase < this.phases.length && remaining > 0) {
      const current = this.phases[phase];
      const { items, rows } = await current.read(ctx, after, remaining);
      (changes[current.key] as unknown[]).push(...items);
      remaining -= rows.length;
      if (rows.length > 0 && remaining === 0) {
        // Página llena: se sigue en este tipo después de la última fila
        const last = rows[rows.length - 1];
        after = { updatedAt: last.updatedAt.toISOString(), id: last.id };
        break;
      }
      phase += 1;
      after = null;
    }
    const done = phase >= this.phases.length;
    const next: SyncCursorState = done
      ? {
          ...state,
          since: mark,
          mark,
          phase: 0,
          after: null,
          iat: clock.now.getTime(),
        }
      : { ...state, mark, phase, after, iat: clock.now.getTime() };

    const [catalogs, alerts] = passStart
      ? await Promise.all([this.catalogs(wineryId), this.alerts(wineryId)])
      : [null, null];
    return {
      serverTime: clock.now.toISOString(),
      nextCursor: encodeSyncCursor(next, this.settings.cursorSecret),
      hasMore: !done,
      changes,
      catalogs,
      alerts,
    };
  }

  // ── Tipos ─────────────────────────────────────────────────────────────────

  private async readTerroirs(
    ctx: PhaseContext,
    after: SyncCursorState['after'],
    take: number,
  ): Promise<PhaseResult> {
    // Todas, también las inactivas (la app sabe así que se dieron de baja)
    const rows = await this.prisma.terroir.findMany({
      where: { wineryId: ctx.wineryId, AND: keyset(ctx, after) },
      orderBy: ORDER,
      take,
    });
    return { rows, items: await this.terroirs.views(rows) };
  }

  private async readLots(
    ctx: PhaseContext,
    after: SyncCursorState['after'],
    take: number,
  ): Promise<PhaseResult> {
    // Abiertos; un lote que pasó a terminal llega una última vez (la app lo retira)
    const rows = await this.prisma.lot.findMany({
      where: {
        wineryId: ctx.wineryId,
        AND: [
          {
            OR: [
              { stage: NON_TERMINAL },
              ...(ctx.since ? [{ updatedAt: { gte: ctx.since } }] : []),
            ],
          },
          ...keyset(ctx, after),
        ],
      },
      include: LOT_VIEW_INCLUDE,
      orderBy: ORDER,
      take,
    });
    const items = rows.map((lot) => {
      const rules = parseLotRules(lot.rules);
      return {
        ...toLotSummary(lot, ctx.today),
        rules,
        locks: lotLocks(lot, rules, ctx.today),
      };
    });
    return { rows, items };
  }

  /** Pesajes de la ventana: ingreso reciente o de un lote abierto. */
  private harvestWindow(ctx: PhaseContext): Prisma.HarvestBatchWhereInput {
    const from = new Date(
      Date.parse(`${ctx.today}T00:00:00.000Z`) -
        this.settings.harvestWindowDays * DAY_MS,
    );
    return {
      wineryId: ctx.wineryId,
      OR: [{ intakeDate: { gte: from } }, { lot: { stage: NON_TERMINAL } }],
    };
  }

  private async readHarvests(
    ctx: PhaseContext,
    after: SyncCursorState['after'],
    take: number,
  ): Promise<PhaseResult> {
    const rows = await this.prisma.harvestBatch.findMany({
      where: { AND: [this.harvestWindow(ctx), ...keyset(ctx, after)] },
      include: HARVEST_INCLUDE,
      orderBy: ORDER,
      take,
    });
    return { rows, items: await this.harvests.views(rows) };
  }

  private async readMaturity(
    ctx: PhaseContext,
    after: SyncCursorState['after'],
    take: number,
  ): Promise<PhaseResult> {
    const rows = await this.prisma.maturityAnalysis.findMany({
      where: {
        wineryId: ctx.wineryId,
        harvestBatch: this.harvestWindow(ctx),
        AND: keyset(ctx, after),
      },
      orderBy: ORDER,
      take,
    });
    const actors = await resolveTraceActors(
      this.prisma,
      rows.map((r) => r.recordedByMembershipId),
    );
    const items = await markRows(
      this.prisma,
      'MATURITY_ANALYSIS',
      rows.map((r) => toMaturityView(r, actors)),
    );
    return { rows, items };
  }

  private async readPhyto(
    ctx: PhaseContext,
    after: SyncCursorState['after'],
    take: number,
  ): Promise<PhaseResult> {
    // Los anulados también: la app tiene que saber que se anularon
    const rows = await this.prisma.phytoDecision.findMany({
      where: {
        wineryId: ctx.wineryId,
        harvestBatch: this.harvestWindow(ctx),
        AND: keyset(ctx, after),
      },
      orderBy: ORDER,
      take,
    });
    const actors = await resolveTraceActors(
      this.prisma,
      rows.map((r) => r.decidedByMembershipId),
    );
    const items = await markRows(
      this.prisma,
      'PHYTO_DECISION',
      rows.map((r) => toDecisionView(r, actors)),
    );
    return { rows, items };
  }

  /** Tanques activos, o cambiados en esta pasada (la app retira los cerrados). */
  private tankWindow(ctx: PhaseContext): Prisma.FermentationTankWhereInput {
    return {
      wineryId: ctx.wineryId,
      OR: [
        { status: ACTIVE_TANKS },
        ...(ctx.since ? [{ updatedAt: { gte: ctx.since } }] : []),
      ],
    };
  }

  private async readTanks(
    ctx: PhaseContext,
    after: SyncCursorState['after'],
    take: number,
  ): Promise<PhaseResult> {
    const rows = await this.prisma.fermentationTank.findMany({
      where: { AND: [this.tankWindow(ctx), ...keyset(ctx, after)] },
      include: {
        harvestBatch: true,
        inputs: { select: { harvestBatchId: true, kg: true } },
        ...TANK_VOLUME_INCLUDE,
      },
      orderBy: ORDER,
      take,
    });
    return { rows, items: await toTankViews(this.prisma, rows) };
  }

  /** En la descarga inicial, solo los últimos días de lecturas y tratamientos. */
  private readingsFrom(ctx: PhaseContext): Date | null {
    return ctx.since
      ? null
      : new Date(ctx.now.getTime() - this.settings.readingsWindowDays * DAY_MS);
  }

  private async readLogs(
    ctx: PhaseContext,
    after: SyncCursorState['after'],
    take: number,
  ): Promise<PhaseResult> {
    const from = this.readingsFrom(ctx);
    const rows = await this.prisma.fermentationLog.findMany({
      where: {
        wineryId: ctx.wineryId,
        fermentationTank: this.tankWindow(ctx),
        ...(from && { recordedAt: { gte: from } }),
        AND: keyset(ctx, after),
      },
      orderBy: ORDER,
      take,
    });
    return {
      rows,
      items: await markRows(this.prisma, 'FERMENTATION_LOG', rows),
    };
  }

  private async readTreatments(
    ctx: PhaseContext,
    after: SyncCursorState['after'],
    take: number,
  ): Promise<PhaseResult> {
    const from = this.readingsFrom(ctx);
    const rows = await this.prisma.enologicalTreatment.findMany({
      where: {
        wineryId: ctx.wineryId,
        fermentationTank: this.tankWindow(ctx),
        ...(from && { appliedAt: { gte: from } }),
        AND: keyset(ctx, after),
      },
      orderBy: ORDER,
      take,
    });
    return { rows, items: await markRows(this.prisma, 'TREATMENT', rows) };
  }

  private async readAttachments(
    ctx: PhaseContext,
    after: SyncCursorState['after'],
    take: number,
  ): Promise<PhaseResult> {
    // De registros (sin lote) o de un lote abierto; solo metadatos
    const scope: Prisma.LotAttachmentWhereInput[] = [
      { OR: [{ lotId: null }, { lot: { stage: NON_TERMINAL } }] },
    ];
    if (ctx.ownMembershipId !== undefined) {
      // AGRONOMIST y OPERATOR: del lote, solo los suyos (como el listado)
      scope.push({
        OR: [
          { lotId: null },
          {
            createdByMembershipId:
              ctx.ownMembershipId ?? '00000000-0000-0000-0000-000000000000',
          },
        ],
      });
    }
    const rows = await this.prisma.lotAttachment.findMany({
      where: { wineryId: ctx.wineryId, AND: [...scope, ...keyset(ctx, after)] },
      orderBy: ORDER,
      take,
    });
    const [actors, provenance] = await Promise.all([
      resolveTraceActors(
        this.prisma,
        rows.map((r) => r.createdByMembershipId),
      ),
      provenanceByIds(
        this.prisma,
        'ATTACHMENT',
        rows.map((r) => r.id),
      ),
    ]);
    return {
      rows,
      items: rows.map((r) =>
        toSyncAttachment(
          r,
          actorOf(actors, r.createdByMembershipId),
          provenance.get(r.id) ?? null,
        ),
      ),
    };
  }

  private async readMaturitySamples(
    ctx: PhaseContext,
    after: SyncCursorState['after'],
    take: number,
  ): Promise<PhaseResult> {
    // Los anulados también (la app los retira). En la descarga inicial, solo
    // los medidos en la ventana de los pesajes (60 días por defecto)
    const from = ctx.since
      ? null
      : new Date(ctx.now.getTime() - this.settings.harvestWindowDays * DAY_MS);
    const rows = await this.prisma.maturitySample.findMany({
      where: {
        wineryId: ctx.wineryId,
        ...(from && { measuredAt: { gte: from } }),
        AND: keyset(ctx, after),
      },
      orderBy: ORDER,
      take,
    });
    return { rows, items: await this.samples.views(rows) };
  }

  // ── Catálogos y alertas (primera página de cada pasada) ───────────────────

  private async catalogs(wineryId: string): Promise<SyncCatalogsDto> {
    const [additives, resolved] = await Promise.all([
      this.prisma.$queryRaw<
        { name: string; supplier: string | null; last_dosage: Prisma.Decimal }[]
      >`
        SELECT additive_name AS name,
               additive_supplier AS supplier,
               (array_agg(dosage_applied_g_per_hl ORDER BY applied_at DESC))[1] AS last_dosage
        FROM enological_treatments
        WHERE winery_id = ${wineryId}::uuid
          AND voided_at IS NULL
          AND applied_at >= now() - interval '365 days'
        GROUP BY additive_name, additive_supplier
        ORDER BY count(*) DESC, additive_name ASC
        LIMIT ${MAX_ADDITIVES}`,
      resolveSettingsFromDatabase(this.prisma, wineryId),
    ]);
    const settings: Record<string, unknown> = {};
    for (const key of SYNC_SETTING_KEYS) {
      if (settingEntry(key) && resolved[key])
        settings[key] = resolved[key].value;
    }
    return {
      additives: additives.map((a) => ({
        name: a.name,
        supplier: a.supplier,
        lastDosageGPerHl: Number(a.last_dosage),
      })),
      settings,
    };
  }

  /** Las alertas del panel, solo ids y tipos (a todos los roles de bodega). */
  private async alerts(wineryId: string): Promise<SyncAlertsDto> {
    const dashboard = await this.insights.dashboard(wineryId);
    return {
      fermentation: dashboard.fermentationAlerts.map((a) => ({
        tankId: a.tankId,
        kind: a.kind,
        since: a.lastReadingAt,
      })),
      pendingPhyto: dashboard.pendingPhyto.map((p) => ({
        harvestBatchId: p.harvestBatchId,
        quarantinedSince: p.quarantinedSince,
        quarantineOverdue: p.quarantineOverdue,
      })),
    };
  }
}

function toSyncAttachment(
  row: LotAttachment,
  createdBy: SyncAttachmentDto['createdBy'],
  provenance: ProvenanceView | null,
): SyncAttachmentDto {
  return {
    id: row.id,
    updatedAt: row.updatedAt.toISOString(),
    clientRecordId: row.clientRecordId,
    lotId: row.lotId,
    target:
      row.targetType && row.targetId
        ? {
            type: row.targetType as NonNullable<
              SyncAttachmentDto['target']
            >['type'],
            id: row.targetId,
          }
        : null,
    kind: row.kind,
    title: row.title,
    key: row.key,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    visibility: row.visibility,
    createdAt: row.createdAt.toISOString(),
    createdBy,
    provenance,
  };
}
