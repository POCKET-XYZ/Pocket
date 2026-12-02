'use client';

import {
  MetricsPeriod,
  POCKET_FEE_PERCENT,
  TRUSTLESS_WORK_FEE_PERCENT,
  type ManagerMetrics,
  type MetricsWeek,
} from '@pocket/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ChainCheckSection } from '@/components/manager/chain-check';
import { ErrorAlert, Loading, PageHeader } from '@/components/page';
import { RequireAuth } from '@/components/require-auth';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { StatTile } from '@/components/stat-tile';
import { ChartOrTable, WeeklyBars, weekLabel } from '@/components/charts/weekly-bars';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

const PERIODS: { value: MetricsPeriod; tab: string; hint: string }[] = [
  { value: MetricsPeriod.Week, tab: '7 días', hint: 'en los últimos 7 días' },
  { value: MetricsPeriod.Month, tab: '30 días', hint: 'en los últimos 30 días' },
  { value: MetricsPeriod.Quarter, tab: '90 días', hint: 'en los últimos 90 días' },
  { value: MetricsPeriod.All, tab: 'Histórico', hint: 'desde el lanzamiento' },
];

export default function ManagerMetricsPage() {
  return <RequireAuth roles={['manager']}>{() => <Metrics />}</RequireAuth>;
}

function Metrics() {
  const [period, setPeriod] = useState<MetricsPeriod>(MetricsPeriod.Month);
  const metrics = useQuery({
    queryKey: ['manager', 'metrics', period],
    queryFn: () => api<ManagerMetrics>(`/manager/metrics?period=${period}`),
    // Switching periods keeps the numbers on screen until the new ones arrive.
    placeholderData: keepPreviousData,
  });
  const inPeriod = PERIODS.find((option) => option.value === period)?.hint ?? '';

  return (
    <div>
      <PageHeader
        title="Métricas"
        description="Cómo le va a Pocket. Las cifras marcadas con el período ocurrieron dentro de él; el resto muestra el estado actual."
      />
      <Tabs
        value={period}
        onValueChange={(value) => setPeriod(value as MetricsPeriod)}
        className="mb-6"
      >
        <TabsList>
          {PERIODS.map((option) => (
            <TabsTrigger key={option.value} value={option.value}>
              {option.tab}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {metrics.isLoading ? (
        <Loading label="Cargando métricas" />
      ) : metrics.error && !metrics.data ? (
        <ErrorAlert
          error={metrics.error}
          onRetry={() => metrics.refetch()}
          title="No se pudieron cargar las métricas"
        />
      ) : metrics.data ? (
        <div
          className={cn(
            'space-y-10 transition-opacity',
            metrics.isPlaceholderData && 'opacity-60',
          )}
          aria-busy={metrics.isFetching}
        >
          <Dashboard data={metrics.data} inPeriod={inPeriod} />
          <p className="text-xs text-muted-foreground">
            Actualizado el {dateTime(metrics.data.generatedAt)}. Las semanas empiezan el
            lunes (UTC).
          </p>
          <ChainCheckSection />
        </div>
      ) : null}
    </div>
  );
}

function Dashboard({ data, inPeriod }: { data: ManagerMetrics; inPeriod: string }) {
  const { users, marketplace, money, health } = data;
  const { verification } = users;
  const { offers } = marketplace;

  return (
    <>
      <Overview data={data} inPeriod={inPeriod} />

      <Section title="Usuarios">
        <StatTile
          label="Empresas"
          value={count(users.startups.total)}
          hint={`${count(users.startups.newInPeriod)} ${users.startups.newInPeriod === 1 ? 'nueva' : 'nuevas'} ${inPeriod}`}
        />
        <StatTile
          label="Expertos"
          value={count(users.specialists.total)}
          hint={`${count(users.specialists.newInPeriod)} ${users.specialists.newInPeriod === 1 ? 'nuevo' : 'nuevos'} ${inPeriod}`}
        />
        <StatTile
          label="Cuentas activadas"
          value={count(verification.approved)}
          hint={`Completaron sus datos ${inPeriod}`}
        />
      </Section>

      <Section title="Marketplace">
        <StatTile
          label="Trabajos publicados"
          value={count(marketplace.jobsPosted)}
          hint={inPeriod}
        />
        <StatTile
          label="Trabajos completados"
          value={count(marketplace.jobsCompleted)}
          hint={`Contratos terminados ${inPeriod}, uno por trabajo`}
        />
        <StatTile
          label="Trabajos abiertos"
          value={count(marketplace.openJobs)}
          hint="Ahora mismo"
        />
        <StatTile
          label="Postulaciones"
          value={count(marketplace.applications)}
          hint={inPeriod}
        />
        <StatTile
          label="Postulaciones por trabajo"
          value={marketplace.averageApplicationsPerJob ?? '-'}
          hint={`Promedio de los trabajos publicados ${inPeriod}`}
        />
        <StatTile label="Contrataciones" value={count(offers.sent)} hint={inPeriod} />
        <StatTile
          label="Contrataciones en pie"
          value={count(offers.accepted)}
          hint={`Sin rechazar ni cancelar, ${inPeriod}`}
        />
        <StatTile
          label="Rechazadas por el experto"
          value={count(offers.declined)}
          hint={inPeriod}
        />
        <StatTile
          label="Canceladas por la empresa"
          value={offers.withdrawn === null ? 'Sin registro' : count(offers.withdrawn)}
          hint="Una contratación cancelada antes del depósito se borra, así que no deja registro"
        />
        <StatTile
          label="Términos sin responder"
          value={count(offers.awaitingReply)}
          hint="Ahora mismo. Solo los enviados antes de contratar sin aceptación"
        />
        <StatTile
          label="Tiempo hasta la primera contratación"
          value={marketplace.medianDaysToFirstHire ?? '-'}
          unit={marketplace.medianDaysToFirstHire === null ? undefined : 'días'}
          hint={`Mediana, desde la publicación hasta la primera contratación, ${inPeriod}`}
        />
      </Section>

      <Section title="Dinero">
        <StatTile
          label="Depositado en contratos"
          value={<Usdc amount={money.funded} />}
          unit="USDC"
          hint={`${count(money.contractsFunded)} ${money.contractsFunded === 1 ? 'contrato recibió su depósito' : 'contratos recibieron su depósito'} ${inPeriod}`}
        />
        <StatTile
          label="Liberado a expertos"
          value={<Usdc amount={money.released} />}
          unit="USDC"
          hint={`${inPeriod}, antes de la comisión del ${TRUSTLESS_WORK_FEE_PERCENT}% de Trustless Work`}
        />
        <StatTile
          label="Comisión ganada por Pocket"
          value={<Usdc amount={money.pocketFee} />}
          unit="USDC"
          hint={`${POCKET_FEE_PERCENT}% de cada pago en los contratos creados con la comisión, ${inPeriod}`}
        />
        <StatTile
          label="Enviado desde wallets de Pocket"
          value={<Usdc amount={money.walletPayments} />}
          unit="USDC"
          hint={`${count(money.walletPaymentCount)} ${money.walletPaymentCount === 1 ? 'pago enviado' : 'pagos enviados'} por usuarios desde Pocket a otras wallets ${inPeriod}. El dinero que llega desde afuera no se registra`}
        />
        <StatTile
          label="Guardado en contratos"
          value={<Usdc amount={money.inEscrow} />}
          unit="USDC"
          hint="Ahora mismo, en los contratos activos"
        />
        <StatTile
          label="Contrato promedio"
          value={
            money.averageContract === null ? '-' : <Usdc amount={money.averageContract} />
          }
          unit={money.averageContract === null ? undefined : 'USDC'}
          hint={`De los contratos que recibieron su depósito ${inPeriod}`}
        />
        <StatTile
          label="Reembolsado a empresas"
          value={<Usdc amount={money.refunded} />}
          unit="USDC"
          hint={`Por disputas resueltas, ${inPeriod}`}
        />
      </Section>

      <Section title="Salud">
        <StatTile
          label="Disputas abiertas"
          value={count(health.openDisputes)}
          hint="Ahora mismo"
          attention={health.openDisputes > 0}
          href="/manager/disputes"
        />
        <StatTile
          label="Disputas resueltas"
          value={count(health.disputesResolved)}
          hint={inPeriod}
        />
        <StatTile
          label="Hitos vencidos"
          value={count(health.overdueMilestones)}
          hint="Con la fecha de entrega vencida y todavía sin entregar"
          attention={health.overdueMilestones > 0}
        />
        <StatTile
          label="Esperando el depósito"
          value={count(health.staleAwaitingFunding)}
          hint="Contratados hace más de 3 días y todavía sin depósito"
          attention={health.staleAwaitingFunding > 0}
        />
      </Section>

      <section>
        <h2 className="mb-1 text-xl font-semibold text-navy">Últimas 12 semanas</h2>
        <p className="mb-4 text-sm text-muted-foreground">
          No depende del período. Pasa el cursor o toca una barra para ver su semana.
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          <WeeklyBars
            title="Usuarios nuevos"
            weeks={data.weekly}
            pick={(week) => week.newUsers}
            format={(value) => count(value as number)}
          />
          <WeeklyBars
            title="Trabajos publicados"
            weeks={data.weekly}
            pick={(week) => week.jobsPosted}
            format={(value) => count(value as number)}
          />
          <WeeklyBars
            title="USDC depositado en contratos"
            weeks={data.weekly}
            pick={(week) => week.funded}
            format={(value) => `${shortUsdc(String(value))} USDC`}
          />
          <WeeklyBars
            title="USDC liberado a expertos"
            weeks={data.weekly}
            pick={(week) => week.released}
            format={(value) => `${shortUsdc(String(value))} USDC`}
          />
        </div>
      </section>
    </>
  );
}

/**
 * Small line charts of the last 12 weeks, one per headline number, so the
 * trend reads at a glance. Each card leads with the number for the period.
 */
function Overview({ data, inPeriod }: { data: ManagerMetrics; inPeriod: string }) {
  const { users, marketplace, money, weekly } = data;
  const usdcValue = (value: number | string) => `${shortUsdc(String(value))} USDC`;
  const countValue = (value: number | string) => count(value as number);

  return (
    <section>
      <h2 className="mb-1 text-xl font-semibold text-navy">Resumen</h2>
      <p className="mb-4 text-sm text-muted-foreground">
        El número grande es del período; la línea muestra las últimas 12 semanas. Pasa el
        cursor o toca la línea para ver una semana.
      </p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <WeeklyLine
          title="Usuarios nuevos"
          headline={count(users.startups.newInPeriod + users.specialists.newInPeriod)}
          hint={`Empresas y expertos que se registraron ${inPeriod}`}
          weeks={weekly}
          pick={(week) => week.newUsers}
          format={countValue}
        />
        <WeeklyLine
          title="Trabajos publicados"
          headline={count(marketplace.jobsPosted)}
          hint={inPeriod}
          weeks={weekly}
          pick={(week) => week.jobsPosted}
          format={countValue}
        />
        <WeeklyLine
          title="Trabajos completados"
          headline={count(marketplace.jobsCompleted)}
          hint={inPeriod}
          weeks={weekly}
          pick={(week) => week.jobsCompleted}
          format={countValue}
        />
        <WeeklyLine
          title="USDC depositado en contratos"
          headline={<Usdc amount={money.funded} />}
          unit="USDC"
          hint={inPeriod}
          weeks={weekly}
          pick={(week) => week.funded}
          format={usdcValue}
        />
        <WeeklyLine
          title="USDC liberado"
          headline={<Usdc amount={money.released} />}
          unit="USDC"
          hint={`A expertos ${inPeriod}`}
          weeks={weekly}
          pick={(week) => week.released}
          format={usdcValue}
        />
        <WeeklyLine
          title="Enviado entre wallets"
          headline={<Usdc amount={money.walletPayments} />}
          unit="USDC"
          hint={`De wallets de Pocket a otras direcciones ${inPeriod}`}
          weeks={weekly}
          pick={(week) => week.walletPayments}
          format={usdcValue}
        />
        <WeeklyLine
          title="Comisión ganada por Pocket"
          headline={<Usdc amount={money.pocketFee} />}
          unit="USDC"
          hint={inPeriod}
          weeks={weekly}
          pick={(week) => week.pocketFee}
          format={usdcValue}
        />
      </div>
    </section>
  );
}

/** Plot size in SVG units. The SVG stretches to the card; lines keep 2px. */
const PLOT_WIDTH = 300;
const PLOT_HEIGHT = 80;

/**
 * One series over the last 12 weeks as a 2px line with a faint wash under it.
 * A column per week takes the pointer, so the reader aims at a week rather
 * than at the line; the hovered week gets a hairline and a dot, and its value
 * shows in a tooltip. The latest week is labeled under the headline, and every
 * week is in the table below.
 */
function WeeklyLine({
  title,
  headline,
  unit,
  hint,
  weeks,
  pick,
  format,
}: {
  title: string;
  headline: React.ReactNode;
  unit?: string;
  hint: string;
  weeks: MetricsWeek[];
  pick: (week: MetricsWeek) => number | string;
  format: (value: number | string) => string;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const latest = weeks.length - 1;
  const values = weeks.map(pick);
  // Geometry only: the numbers shown always come from the exact values.
  const heights = values.map(Number);
  const max = Math.max(...heights, 0);
  const peak = heights.indexOf(max);

  const xOf = (index: number) =>
    weeks.length > 1 ? (index / (weeks.length - 1)) * PLOT_WIDTH : PLOT_WIDTH / 2;
  // A flat line of zeros sits on the baseline.
  const yOf = (index: number) =>
    max > 0 ? PLOT_HEIGHT - (heights[index] / max) * PLOT_HEIGHT : PLOT_HEIGHT;
  const line = weeks
    .map((_, index) => `${index === 0 ? 'M' : 'L'}${xOf(index)},${yOf(index)}`)
    .join(' ');
  const area = `${line} L${xOf(latest)},${PLOT_HEIGHT} L${xOf(0)},${PLOT_HEIGHT} Z`;

  const summary =
    weeks.length === 0
      ? `${title}: sin datos`
      : max === 0
        ? `${title}, últimas 12 semanas: cero en todas las semanas.`
        : `${title}, últimas 12 semanas: ${format(values[0])} en la semana del ${weekLabel(weeks[0].weekStart)}, ${format(values[latest])} esta semana, máximo de ${format(values[peak])} en la semana del ${weekLabel(weeks[peak].weekStart)}.`;

  const shown = selected ?? latest;
  const left = `${(xOf(shown) / PLOT_WIDTH) * 100}%`;
  const top = `${(yOf(shown) / PLOT_HEIGHT) * 100}%`;
  // Keep the tooltip inside the card: it hangs right of the points in the
  // first third, left of them in the last, and centered in between.
  const third = weeks.length / 3;
  const shift =
    shown < third
      ? 'translate-x-0'
      : shown >= weeks.length - third
        ? '-translate-x-full'
        : '-translate-x-1/2';

  return (
    <figure className="min-w-0 rounded-2xl border border-border bg-card p-4">
      <figcaption>
        <h3 className="font-sans text-sm font-medium text-muted-foreground">{title}</h3>
        <p className="mt-1 font-heading text-2xl leading-tight font-bold text-navy wrap-anywhere">
          {headline}
          {unit ? (
            <span className="ml-1 font-sans text-sm font-normal text-muted-foreground">
              {unit}
            </span>
          ) : null}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{capitalize(hint)}</p>
      </figcaption>

      {weeks.length > 0 ? (
        <ChartOrTable title={title} weeks={weeks} values={values} format={format}>
          <div className="relative mt-4 h-20" onMouseLeave={() => setSelected(null)}>
            <svg
              role="img"
              aria-label={summary}
              viewBox={`0 0 ${PLOT_WIDTH} ${PLOT_HEIGHT}`}
              preserveAspectRatio="none"
              className="absolute inset-0 size-full overflow-visible"
            >
              <line
                x1={0}
                x2={PLOT_WIDTH}
                y1={PLOT_HEIGHT}
                y2={PLOT_HEIGHT}
                className="stroke-border"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
              <path d={area} className="fill-chart-1/10" />
              <path
                d={line}
                fill="none"
                className="stroke-chart-1"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>

            {selected !== null ? (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-muted-foreground/40"
                style={{ left }}
              />
            ) : null}
            {/* The dot is HTML so the stretched SVG cannot squash it into an oval. */}
            <span
              aria-hidden
              className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-chart-1"
              style={{ left, top }}
            />
            {selected !== null ? (
              <span
                aria-hidden
                className={cn(
                  'pointer-events-none absolute -top-2 z-10 w-max max-w-40 -translate-y-full rounded-lg border border-border bg-card px-2 py-1 text-xs shadow-sm wrap-anywhere',
                  shift,
                )}
                style={{ left }}
              >
                <span className="block font-semibold text-navy">
                  {format(values[selected])}
                </span>
                <span className="block text-muted-foreground">
                  {selected === latest
                    ? 'Esta semana'
                    : `Semana del ${weekLabel(weeks[selected].weekStart)}`}
                </span>
              </span>
            ) : null}

            {/* One hit area per week, centered on its point and as wide as the gap between points. */}
            <div className="absolute inset-0">
              {weeks.map((week, index) => (
                <button
                  key={week.weekStart}
                  type="button"
                  aria-label={`${title}, semana del ${weekLabel(week.weekStart)}: ${format(values[index])}`}
                  aria-pressed={index === selected}
                  onMouseEnter={() => setSelected(index)}
                  onFocus={() => setSelected(index)}
                  onBlur={() => setSelected(null)}
                  onClick={() => setSelected(index)}
                  className="absolute inset-y-0 -translate-x-1/2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  style={{
                    left: `${(xOf(index) / PLOT_WIDTH) * 100}%`,
                    width: `${100 / Math.max(weeks.length - 1, 1)}%`,
                  }}
                />
              ))}
            </div>
          </div>
          <div className="mt-1 flex justify-between gap-2 text-xs text-muted-foreground">
            <span>{weekLabel(weeks[0].weekStart)}</span>
            <span>
              Esta semana:{' '}
              <span className="font-medium text-navy">{format(values[latest])}</span>
            </span>
          </div>
        </ChartOrTable>
      ) : null}
    </figure>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-4 text-xl font-semibold text-navy">{title}</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {children}
      </div>
    </section>
  );
}

/** A count with thousands separators. */
function count(value: number): string {
  return value.toLocaleString('en-US');
}

/** An amount rounded to cents, to read at a glance. */
function shortUsdc(amount: string): string {
  const value = Number(amount);
  return value > 0 && value < 0.01
    ? '<0.01'
    : value.toLocaleString('en-US', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      });
}

/** An amount rounded to cents; the exact one on hover. */
function Usdc({ amount }: { amount: string }) {
  return <span title={`${exactUsdc(amount)} USDC`}>{shortUsdc(amount)}</span>;
}

/**
 * A USDC amount exactly as the API sent it, with thousands separators. Never
 * through a float, so no decimal is lost or invented.
 */
function exactUsdc(amount: string): string {
  const [whole, fraction] = amount.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction ? `${grouped}.${fraction}` : grouped;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
