#!/usr/bin/env node
/**
 * Seeds a demo ScopeProfit instance with fictional projects over MCP.
 * Refuses to run against anything that is not a local or throwaway-tunnel endpoint.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};

const url = option('--url', 'http://127.0.0.1:3001/api/mcp');
const key = option('--key', process.env.SCOPEPROFIT_DEMO_KEY);
const host = new URL(url).hostname;
const local = ['127.0.0.1', 'localhost', '::1'].includes(host);
if (!local && !host.endsWith('.trycloudflare.com'))
  throw new Error(`Refusing to seed ${host}: only local or trycloudflare demo endpoints`);
if (!key) throw new Error('Pass --key or set SCOPEPROFIT_DEMO_KEY');

const projects = [
  {
    name: 'Catálogo online para Cafetería Andina',
    clientName: 'Cafetería Andina',
    input:
      'Somos una cafetería de barrio en Tucumán y queremos vender café de especialidad online. Necesitamos un catálogo con 40 productos, carrito, pago con Mercado Pago y envíos en la ciudad. Tenemos fotos propias. El logo ya existe. Queremos tenerlo antes de fin de año.',
  },
  {
    name: 'Turnos para consultorio odontológico',
    clientName: 'Consultorio Sonrisa',
    input:
      'Necesitamos que los pacientes reserven turnos solos, que se les mande un recordatorio por WhatsApp y que la secretaria pueda ver la agenda del día. Hoy se maneja todo por teléfono.',
  },
];

const client = new Client({ name: 'scopeprofit-demo-seed', version: '1.0.0' });
await client.connect(
  new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
  }),
);
try {
  for (const project of projects) {
    const created = await client.callTool({
      name: 'create_project',
      arguments: { name: project.name, client_name: project.clientName },
    });
    if (created.isError) throw new Error(JSON.stringify(created.structuredContent));
    const { projectId } = created.structuredContent;
    const added = await client.callTool({
      name: 'add_client_input',
      arguments: { project_id: projectId, text: project.input, analyze: false },
    });
    if (added.isError) throw new Error(JSON.stringify(added.structuredContent));
    process.stdout.write(`seeded ${project.name} (${projectId})\n`);
  }
  const listed = await client.callTool({ name: 'list_projects', arguments: {} });
  process.stdout.write(`${JSON.stringify(listed.structuredContent, null, 2)}\n`);
} finally {
  await client.close();
}
