// The routes API Gateway sends to the API: the ones infra/api.tf lists (tests keep the handler in step)
import { readFileSync } from 'node:fs';

export const ROUTES = [...readFileSync(new URL('../../infra/api.tf', import.meta.url), 'utf8')
  .match(/routes = \[([\s\S]*?)\]/)[1].matchAll(/"([A-Z]+ [^"]+)"/g)].map((m) => m[1]);
