import type { Metadata } from 'next';
import Link from 'next/link';
import { buildPageMetadata } from '@/lib/seo';
import { SitePath } from '@/lib/site';
import { REPO_URL } from '../content';
import s from '../docs/docs.module.css';

export const metadata: Metadata = {
  ...buildPageMetadata(SitePath.Faq),
  title: 'Preguntas frecuentes | ScopeProfit',
  description:
    'Preguntas frecuentes sobre ScopeProfit: qué es, cómo definir el alcance a partir de un mensaje de cliente, precios, instalación, agentes compatibles y límites conocidos.',
};

export const dynamic = 'force-static';

interface FaqItem {
  question: string;
  answer: string;
}

const FAQ_ITEMS: FaqItem[] = [
  {
    question: '¿Qué es ScopeProfit?',
    answer:
      'Un MCP open source (MIT) que le da a tu agente de IA las herramientas para convertir un pedido de cliente en un documento de alcance versionado (requisitos, supuestos, riesgos y horas orientativas), exportable a PDF o Word.',
  },
  {
    question: '¿Cómo defino el alcance de un proyecto a partir de un mensaje de cliente?',
    answer:
      'Pegás el pedido (o una captura) en tu agente; ScopeProfit lo registra, lista las dudas pendientes, las respondés y obtenés el documento con cada requisito citado al mensaje original.',
  },
  {
    question: '¿ScopeProfit fija precios?',
    answer:
      'No. Estima rangos de horas y calcula montos solo con la tarifa que vos cargás. El precio final lo decidís vos, siempre.',
  },
  {
    question: '¿Es gratis?',
    answer:
      'Sí, es MIT y se autohospeda. Una instancia en Cloudflare Workers (free) con Neon Postgres (free) alcanza para correrlo sin pagar nada.',
  },
  {
    question: '¿Qué necesito para instalarlo?',
    answer:
      'Node 22, pnpm y una base PostgreSQL. Un agente que sepa ejecutar comandos puede clonar el repo, instalar y crear su propia API key en minutos siguiendo la guía de /docs.',
  },
  {
    question: '¿Con qué agentes funciona?',
    answer:
      'Con Claude (Code, Desktop y conector), ChatGPT (con OAuth), Cursor y cualquier cliente MCP, por stdio o HTTP.',
  },
  {
    question: '¿Tiene interfaz web o portal para el cliente?',
    answer:
      'No. El producto es el MCP. Es para el desarrollador, que se encarga de la comunicación con su cliente y comparte los links de descarga firmados.',
  },
  {
    question: '¿Qué pasa si el cliente cambia algo después de aprobar?',
    answer:
      'La versión aprobada queda bloqueada y el cambio se registra con log_change_request, sin romper lo aprobado.',
  },
  {
    question: '¿Qué límites tiene?',
    answer:
      'Rate limit de 120 requests por minuto por IP, links de descarga firmados que vencen (60 minutos por defecto) e imágenes de hasta 10 MB con URLs https públicas. La lista completa está en /docs.',
  },
  {
    question: '¿En qué se diferencia de Elumre, Apropo o ScopeGuard?',
    answer: 'La comparación honesta, con cuándo conviene cada una, está en /alternativas.',
  },
];

const FAQ_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: FAQ_ITEMS.map((item) => ({
    '@type': 'Question',
    name: item.question,
    acceptedAnswer: { '@type': 'Answer', text: item.answer },
  })),
};

export default function FaqPage() {
  return (
    <div className={s.page}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(FAQ_JSON_LD) }}
      />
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
          <h1 className={s.title}>Preguntas frecuentes</h1>
          <p className={s.lead}>
            Lo esencial sobre ScopeProfit en diez respuestas cortas. El detalle técnico está en la{' '}
            <Link href="/docs">documentación</Link> y el código en <a href={REPO_URL}>GitHub</a>.
          </p>
        </section>

        <section className={s.section}>
          {FAQ_ITEMS.map((item) => (
            <article key={item.question}>
              <h3>{item.question}</h3>
              <p>{item.answer}</p>
            </article>
          ))}
        </section>
      </main>
    </div>
  );
}
