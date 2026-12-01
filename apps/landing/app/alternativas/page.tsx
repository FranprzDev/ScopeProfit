import type { Metadata } from 'next';
import Link from 'next/link';
import { buildPageMetadata } from '@/lib/seo';
import { SitePath } from '@/lib/site';
import { REPO_URL } from '../content';
import s from '../docs/docs.module.css';

export const metadata: Metadata = {
  ...buildPageMetadata(SitePath.Alternativas),
  title: 'ScopeProfit vs Elumre, Apropo y otras herramientas de alcance | ScopeProfit',
  description:
    'Comparación honesta entre ScopeProfit (MCP open source y autohospedado) y otras herramientas de estimación y alcance: Elumre, Apropo, ScopeGuard y TallyOps. Cuándo conviene cada una.',
};

export const dynamic = 'force-static';

interface Alternative {
  name: string;
  what: string;
  cost: string;
  best: string;
}

const ALTERNATIVES: Alternative[] = [
  {
    name: 'ScopeProfit',
    what: 'MCP para definir alcance (requisitos citados, dudas abiertas, riesgos, horas orientativas) y cotizar con tus tarifas. Autohospedado, sin cuenta ni registro.',
    cost: 'Gratis (MIT); el hosting propio entra en un free tier.',
    best: 'Freelancers y agencias chicas que quieren controlar sus datos y partir del mensaje del cliente.',
  },
  {
    name: 'Elumre',
    what: 'Software de estimación y propuestas con editor web y 26 acciones MCP; el cliente recibe un link donde activa o desactiva alcance y el precio se actualiza en vivo.',
    cost: 'Gratis por 5 estimaciones; después USD 15/mes individual o USD 24 por usuario, facturado anual.',
    best: 'Quien quiere editor web, margen en vivo y propuesta interactiva sin instalar nada.',
  },
  {
    name: 'Apropo',
    what: 'Estimaciones para agencias con biblioteca de elementos reutilizables y MCP.',
    cost: 'Según su sitio.',
    best: 'Agencias con un proceso de estimación ya establecido.',
  },
  {
    name: 'ScopeGuard',
    what: 'Bot de Slack que compara pedidos del cliente contra el SOW y avisa al PM de los desvíos.',
    cost: 'Según su sitio.',
    best: 'Controlar scope creep durante el proyecto, no la definición inicial.',
  },
  {
    name: 'TallyOps',
    what: 'Tiempo y alcance para equipos que construyen con agentes: timesheets automáticos y QuickBooks.',
    cost: 'Según su sitio.',
    best: 'Seguimiento de horas, no definición de alcance.',
  },
];

export default function AlternativasPage() {
  return (
    <div className={s.page}>
      <header className={s.header}>
        <Link className={s.brand} href="/">
          ScopeProfit
        </Link>
        <Link className={s.back} href="/">
          ← Volver al inicio
        </Link>
      </header>

      <main className={s.main}>
        <section>
          <h1 className={s.title}>ScopeProfit vs otras herramientas de alcance</h1>
          <p className={s.lead}>
            ScopeProfit es un MCP open source (MIT) que convierte lo que pide un cliente en un
            documento de alcance versionado y, si querés, una cotización con tus tarifas. Lo
            instalás vos y lo usa tu agente (Claude, ChatGPT, Cursor). Este es un resumen honesto de
            cuándo conviene y cuándo no.
          </p>
        </section>

        <section className={s.section}>
          <h2>Comparación</h2>
          <table className={s.table}>
            <thead>
              <tr>
                <th>Herramienta</th>
                <th>Qué es</th>
                <th>Costo</th>
                <th>Mejor para</th>
              </tr>
            </thead>
            <tbody>
              {ALTERNATIVES.map((tool) => (
                <tr key={tool.name}>
                  <td>{tool.name}</td>
                  <td>{tool.what}</td>
                  <td>{tool.cost}</td>
                  <td>{tool.best}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>Precios de terceros verificados el 01/12/2026; pueden cambiar.</p>
        </section>

        <section className={s.section}>
          <h2>Cuándo no elegir ScopeProfit</h2>
          <p>
            Si querés una app web con login, un link interactivo para tu cliente o un servicio
            alojado sin instalar nada, ScopeProfit no es para vos: no tiene interfaz web ni portal
            de cliente. El desarrollador se encarga de la comunicación y registra la decisión con{' '}
            <code>decide_quote</code>. En ese caso Elumre o Apropo encajan mejor.
          </p>
        </section>

        <section className={s.section}>
          <h2>Cuándo sí</h2>
          <p>
            Si querés open source, tus datos en tu propia base, costo cero y que tu agente arme el
            alcance desde el chat del cliente, <a href={REPO_URL}>cloná el repo</a> y seguí la{' '}
            <Link href="/docs">guía de instalación</Link>.
          </p>
          <p>Las horas son orientativas, no un precio: el precio lo definís vos.</p>
        </section>
      </main>
    </div>
  );
}
