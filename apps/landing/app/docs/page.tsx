import type { Metadata } from 'next';
import Link from 'next/link';
import { buildPageMetadata } from '@/lib/seo';
import { SitePath } from '@/lib/site';
import { REPO_URL } from '../content';
import s from './docs.module.css';

export const metadata: Metadata = {
  ...buildPageMetadata(SitePath.Docs),
  title: 'Documentación | ScopeProfit',
  description:
    'Cómo instalar ScopeProfit y conectar tu agente de IA al MCP: instalación autoalojada paso a paso, API key propia, stdio y HTTP local, OAuth para ChatGPT y Claude, las 20 tools con ejemplos reales y los límites conocidos.',
};

export const dynamic = 'force-static';

type Kind = 'read' | 'write' | 'destructive';

interface ToolDoc {
  name: string;
  kind: Kind;
  description: string;
  example: string;
}

/** Every description and example below mirrors docs/mcp.md and apps/api/src/modules/mcp/registry.ts. */
const TOOLS: ToolDoc[] = [
  {
    name: 'create_project',
    kind: 'write',
    description: 'Crea un proyecto (solo necesita un nombre). Devuelve el id.',
    example: '{ "name": "Sitio institucional para Cafetería Andina" }',
  },
  {
    name: 'list_projects',
    kind: 'read',
    description: 'Lista tus proyectos con id, título, estado del scope y de la cotización.',
    example: '{}',
  },
  {
    name: 'get_project',
    kind: 'read',
    description: 'Detalle del proyecto: estado, versiones del brief/documento y conteos.',
    example: '{ "project_id": "<id>" }',
  },
  {
    name: 'archive_project',
    kind: 'destructive',
    description: 'Archiva el proyecto. Pedí confirmación explícita del usuario antes de llamarla.',
    example: '{ "project_id": "<id>" }',
  },
  {
    name: 'add_client_input',
    kind: 'write',
    description: 'Agrega un mensaje del cliente. Re-analiza y devuelve el estado del scope.',
    example:
      '{ "project_id": "<id>", "text": "Necesitamos una web con catálogo de 40 productos, en español, para fin de mes." }',
  },
  {
    name: 'get_input_image',
    kind: 'read',
    description: 'Devuelve una imagen adjuntada a un input (file_id de get_conversation).',
    example: '{ "project_id": "<id>", "file_id": "<id>" }',
  },
  {
    name: 'get_tldr',
    kind: 'read',
    description: 'Resumen accionable: estado, pendientes, próximo paso.',
    example: '{ "project_id": "<id>" }',
  },
  {
    name: 'list_pending_questions',
    kind: 'read',
    description: 'Preguntas que el análisis marcó como abiertas.',
    example: '{ "project_id": "<id>" }',
  },
  {
    name: 'answer_question',
    kind: 'write',
    description: 'Responde una pregunta pendiente (con control de concurrencia).',
    example:
      '{ "project_id": "<id>", "question_id": "<id>", "answer": "El tono es cercano pero profesional", "expected_version": 3 }',
  },
  {
    name: 'get_scope_document',
    kind: 'read',
    description: 'Documento de alcance completo en Markdown, con el brief y su versión.',
    example: '{ "project_id": "<id>" }',
  },
  {
    name: 'update_scope_section',
    kind: 'write',
    description: 'Reemplaza una sección del scope y re-analiza.',
    example:
      '{ "project_id": "<id>", "section": "assumptions", "value": "El cliente provee textos y fotos", "expected_version": 4 }',
  },
  {
    name: 'approve_scope',
    kind: 'write',
    description: 'Aprueba el alcance y devuelve un link Markdown firmado. Bloquea el proyecto.',
    example: '{ "project_id": "<id>", "document_version": 5 }',
  },
  {
    name: 'export_document',
    kind: 'write',
    description: 'Exporta el alcance a PDF o Word y devuelve un link firmado.',
    example: '{ "project_id": "<id>", "format": "pdf", "version": 5 }',
  },
  {
    name: 'log_change_request',
    kind: 'write',
    description:
      'Registra un pedido de cambio del cliente y lo clasifica: dentro del alcance, fuera o ambiguo.',
    example: '{ "project_id": "<id>", "request": "El cliente agregó una sección de blog" }',
  },
  {
    name: 'list_change_requests',
    kind: 'read',
    description: 'Lista los change requests del proyecto con su estado y clasificación.',
    example: '{ "project_id": "<id>" }',
  },
  {
    name: 'get_conversation',
    kind: 'read',
    description: 'Historial de mensajes cliente/agente, en orden cronológico.',
    example: '{ "project_id": "<id>", "limit": 50 }',
  },
  {
    name: 'get_quote',
    kind: 'read',
    description: 'La cotización vigente del proyecto, o una por id.',
    example: '{ "project_id": "<id>" }',
  },
  {
    name: 'save_quote',
    kind: 'write',
    description:
      'Crea o reemplaza el borrador de cotización: líneas con rangos de horas e hitos de pago, con tu tarifa.',
    example:
      '{ "project_id": "<id>", "rate_card": { "hourly_rate": 25, "currency": "USD" }, "lines": [{ "module": "Landing page", "min_hours": 20, "max_hours": 30 }], "milestones": [{ "name": "Anticipo", "percent": 50 }] }',
  },
  {
    name: 'export_quote',
    kind: 'write',
    description: 'Exporta la cotización a PDF o Word y devuelve un link firmado.',
    example: '{ "project_id": "<id>", "format": "pdf" }',
  },
  {
    name: 'decide_quote',
    kind: 'write',
    description: 'Marca el borrador como aceptado o rechazado. No se puede deshacer.',
    example: '{ "project_id": "<id>", "decision": "accepted" }',
  },
];

const KIND_LABEL: Record<Kind, string> = {
  read: 'lectura',
  write: 'escritura',
  destructive: 'destructiva',
};

function kindClass(kind: Kind): string {
  if (kind === 'read') return `${s.kind} ${s.kindRead}`;
  if (kind === 'write') return `${s.kind} ${s.kindWrite}`;
  return `${s.kind} ${s.kindDestructive}`;
}

export default function DocsPage() {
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
          <h1 className={s.title}>Documentación</h1>
          <p className={s.lead}>
            Todo lo que necesita tu agente de IA para instalar y usar ScopeProfit: la instalación
            paso a paso, la autenticación, las 20 tools con ejemplos reales y el flujo típico de
            trabajo.
          </p>
        </section>

        <section className={s.section}>
          <h2>Qué es ScopeProfit</h2>
          <p>
            ScopeProfit es un MCP server open source que le da a tu agente de IA (ChatGPT, Claude,
            Claude Code o cualquier cliente MCP) las herramientas para convertir pedidos de clientes
            en un alcance claro y un presupuesto con tus tarifas. No tiene interfaz propia: el
            producto es el MCP. Vos le contás al agente lo que pidió el cliente; el agente analiza,
            pregunta lo que falta, redacta el scope, lo exporta a PDF o Word y arma la cotización.
            Los links de descarga firmados los compartís vos con tu cliente.
          </p>
        </section>

        <section className={s.section}>
          <h2>Probar sin instalar nada (sin key)</h2>
          <p>
            La instancia pública no pide API key. Conectá tu cliente MCP (Streamable HTTP) a{' '}
            <code>https://scopeprofit-mcp.franutn23.workers.dev/api/mcp</code> y usá las tools: cada
            sesión recibe un espacio temporal aislado (hasta 5 proyectos) que se borra solo a las 24
            horas. Hay un límite por IP para evitar abuso. Para conservar proyectos y exports,
            instalá tu propia instancia (abajo) y creá tu key.
          </p>
          <pre className={s.pre}>
            <code>{`claude mcp add scopeprofit --transport http https://scopeprofit-mcp.franutn23.workers.dev/api/mcp`}</code>
          </pre>
        </section>

        <section className={s.section}>
          <h2>Conectar tu agente</h2>
          <p>
            ScopeProfit se autoaloja: lo instalás vos (o tu agente) en tu máquina o tu servidor y
            queda bajo tu control. No hay que pedirle nada a nadie: cualquier agente que sepa
            ejecutar comandos puede seguir esta página e instalarlo solo. Necesitás Node 22, pnpm y
            una base PostgreSQL.
          </p>

          <h3 id="instalar">1. Instalar</h3>
          <pre className={s.pre}>
            <code>{`git clone https://github.com/FranprzDev/ScopeProfit.git
cd ScopeProfit
pnpm install --frozen-lockfile
cp .env.example .env
chmod 600 .env
# Editá .env: configurá DATABASE_URL y ENCRYPTION_KEY
# (32 bytes aleatorios en base64; generala con:
#   node scripts/preflight.mjs --generate-secrets)
# Dejá AI_GATEWAY_API_KEY vacío para redactar desde el cliente.
set -a
. ./.env
set +a
pnpm --filter @scopeprofit/contracts run build
pnpm run db:migrate
pnpm --filter @scopeprofit/api run build`}</code>
          </pre>
          <p>
            Si no tenés PostgreSQL a mano, con Docker alcanza:{' '}
            <code>
              docker run -d -p 5432:5432 -e POSTGRES_USER=scopeprofit -e
              POSTGRES_PASSWORD=una-clave-larga -e POSTGRES_DB=scopeprofit postgres:17-alpine
            </code>{' '}
            y en <code>.env</code>:{' '}
            <code>
              DATABASE_URL=postgresql://scopeprofit:una-clave-larga@localhost:5432/scopeprofit
            </code>
            .
          </p>
          <p>
            ¿Sin Docker? También sirve una PostgreSQL gestionada con free tier (por ejemplo{' '}
            <a href="https://neon.com">Neon</a>): te dan la <code>DATABASE_URL</code> lista para
            pegar en <code>.env</code>. La instancia pública del autor corre así, sin pagar nada:
            Cloudflare Workers (free) + Neon Postgres (free); el código del worker está en{' '}
            <code>apps/mcp-worker</code> del repo.
          </p>

          <h3>2. Crear tu API key</h3>
          <p>Vos sos el operador de tu instalación: la key la creás vos con un comando.</p>
          <pre className={s.pre}>
            <code>{`pnpm --filter @scopeprofit/api run mcp:keys create --email tu@email.com --label "mi-agente"`}</code>
          </pre>
          <p>
            Devuelve una key <code>sp_live_…</code> (se muestra una sola vez). Autentica como{' '}
            <code>Authorization: Bearer sp_live_…</code>. Ojo: todas las keys de una instalación
            comparten la misma vista de proyectos (no hay aislamiento entre keys); solo las sesiones
            anónimas están aisladas entre sí y de las keys. No cargues datos sensibles en una
            instancia compartida.
          </p>

          <h3>3. Conectar el agente</h3>
          <p>
            <strong>stdio (Claude Code, Cursor, Claude Desktop):</strong> el camino más simple, todo
            local. El cliente ejecuta este comando en la carpeta del repo. Pasale los valores de{' '}
            <code>DATABASE_URL</code>, <code>ENCRYPTION_KEY</code>, <code>PUBLIC_API_URL</code> y{' '}
            <code>SCOPEPROFIT_API_KEY</code> en el entorno:
          </p>
          <pre className={s.pre}>
            <code>{`pnpm --filter @scopeprofit/api run mcp:stdio`}</code>
          </pre>
          <p>
            <strong>HTTP local:</strong> con el entorno ya cargado, ejecutá{' '}
            <code>pnpm run dev:api</code> y el endpoint queda en{' '}
            <code>http://localhost:3001/api/mcp</code> (Streamable HTTP, Bearer key).
          </p>
          <p>
            <strong>ChatGPT o Claude (conector remoto):</strong> necesitás exponer tu instancia con
            HTTPS público y ahí entra el OAuth 2.1 (registro dinámico + PKCE): al conectar, el
            cliente se registra solo y la pantalla de consentimiento te pide tu API key una vez.
            Para exponerla gratis alcanza con un Cloudflare Worker (free tier): la instancia del
            autor corre en <code>scopeprofit-mcp.franutn23.workers.dev</code>. La guía de despliegue
            (overlay Caddy con <code>docker-compose.mcp.yml</code> y <code>MCP_DOMAIN</code>, o
            Cloudflare Workers) está en{' '}
            <a href={`${REPO_URL}/blob/main/docs/self-host-chatgpt.md`}>
              docs/self-host-chatgpt.md
            </a>{' '}
            y la referencia completa en{' '}
            <a href={`${REPO_URL}/blob/main/docs/mcp.md`}>docs/mcp.md</a>.
          </p>
        </section>

        <section className={s.section}>
          <h2>Las 20 tools</h2>
          <p>
            Todas las tools están en inglés (nombres, descripciones y errores) para que cualquier
            agente las entienda, pero el contenido puede ser en cualquier idioma. Cada ejemplo
            muestra el JSON real de argumentos.
          </p>
          <table className={s.table}>
            <thead>
              <tr>
                <th>Tool</th>
                <th>Tipo</th>
                <th>Qué hace</th>
                <th>Ejemplo</th>
              </tr>
            </thead>
            <tbody>
              {TOOLS.map((tool) => (
                <tr key={tool.name}>
                  <td>
                    <code>{tool.name}</code>
                  </td>
                  <td>
                    <span className={kindClass(tool.kind)}>{KIND_LABEL[tool.kind]}</span>
                  </td>
                  <td>{tool.description}</td>
                  <td>
                    <code>{tool.example}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className={s.section}>
          <h2>Flujo típico</h2>
          <ol>
            <li>
              <code>create_project</code> con el nombre del trabajo.
            </li>
            <li>
              <code>add_client_input</code> con el pedido del cliente, en lenguaje natural (podés
              adjuntar imágenes con <code>image_url</code>).
            </li>
            <li>
              <code>get_tldr</code> para ver qué falta y cuál es el próximo paso.
            </li>
            <li>
              <code>list_pending_questions</code> y <code>answer_question</code> hasta que no queden
              pendientes (si la conversación avanza, <code>get_tldr</code> o{' '}
              <code>get_scope_document</code> te dan la versión vigente para{' '}
              <code>expected_version</code>).
            </li>
            <li>
              <code>get_scope_document</code> para revisar el alcance y ajustarlo con{' '}
              <code>update_scope_section</code> si hace falta.
            </li>
            <li>
              <code>approve_scope</code> cuando esté cerrado: devuelve un link Markdown firmado para
              compartir.
            </li>
            <li>
              <code>export_document</code> (pdf o docx) para la versión final.
            </li>
            <li>
              <code>save_quote</code> con líneas e hitos de pago, <code>export_quote</code> para el
              PDF o Word, y <code>decide_quote</code> cuando el cliente responde.
            </li>
          </ol>
          <p>
            Si el cliente pide un cambio, antes o después de la aprobación:{' '}
            <code>log_change_request</code> lo registra y lo clasifica como <code>in_scope</code>,{' '}
            <code>out_of_scope</code> o <code>ambiguous</code>, y <code>list_change_requests</code>{' '}
            te devuelve el historial. Antes de aprobar podés editar el alcance con{' '}
            <code>update_scope_section</code>; una vez aprobado, el proyecto queda bloqueado y{' '}
            <code>update_scope_section</code> y <code>add_client_input</code> responden{' '}
            <code>PROJECT_LOCKED</code>, así que el alcance nuevo se acuerda fuera del documento.
          </p>
        </section>

        <section className={s.section}>
          <h2>Límites conocidos</h2>
          <ul>
            <li>
              Rate limit: 120 requests por minuto por IP (configurable). Al superarlo responde 429
              con <code>RATE_LIMITED</code> y un cuerpo JSON.
            </li>
            <li>
              Los links firmados de descarga vencen (por defecto a los 60 minutos, configurable): un
              link vencido responde 410 <code>EXPIRED</code> y uno inexistente 404{' '}
              <code>INVALID</code>. Generá un link nuevo con <code>export_document</code> o{' '}
              <code>export_quote</code>.
            </li>
            <li>
              Aprobar el scope bloquea el proyecto: ya no acepta inputs ni ediciones de scope. Los
              cambios van por <code>log_change_request</code>.
            </li>
            <li>
              Las escrituras del scope usan <code>expected_version</code> como control de
              concurrencia; si no coincide responde <code>VERSION_CONFLICT</code> con la versión
              actual para reintentar.
            </li>
            <li>
              Imágenes: hasta 5 por input, máximo 10 MB cada una, y las URLs deben ser https
              públicas accesibles desde el servidor (se descargan en el backend).
            </li>
            <li>
              Hay una sola cotización por proyecto: <code>save_quote</code> la crea o reemplaza
              mientras esté en borrador. <code>decide_quote</code> cierra la cotización: después de
              aceptar o rechazar no se puede editar, pero el PDF o Word se puede seguir exportando.
              <code> valid_until</code> no puede quedar en el pasado.
            </li>
            <li>
              El servidor es stateless: cada request viaja completo (endpoint <code>/api/mcp</code>{' '}
              con POST JSON, sin sesiones SSE).
            </li>
            <li>
              Errores: cuerpo JSON <code>{'{ "error": { "code", "message" } }'}</code>. Códigos
              frecuentes: <code>INVALID_API_KEY</code> (key inválida o revocada),{' '}
              <code>NOT_FOUND</code>, <code>VERSION_CONFLICT</code>, <code>QUOTE_NOT_DRAFT</code>,{' '}
              <code>RATE_LIMITED</code>. El mensaje siempre indica cómo seguir.
            </li>
          </ul>
        </section>
      </main>
    </div>
  );
}
