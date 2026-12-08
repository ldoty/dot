// Signs in to PowerSchool from this Mac with the login in SSM and prints what it read, and the text
// it would send. Saves nothing and texts nobody: for checking the parser against the real portal.
//   node tools/grades/scripts/dry-run.mjs [--html]     --html also saves each page to the scratch dir given by $OUT
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { writeFileSync } from 'node:fs';
import { scrape } from '../api/powerschool.mjs';
import { message } from '../api/run.mjs';

process.env.AWS_PROFILE ??= 'ldoty';
const raw = (await new SSMClient({ region: 'us-east-1' }).send(new GetParameterCommand({ Name: '/family/grades/powerschool', WithDecryption: true }))).Parameter.Value;
const { account, password } = JSON.parse(raw);

let n = 0;
const fetchFn = async (url, init) => {
  const r = await fetch(url, init);
  if (!process.argv.includes('--html') || !process.env.OUT) return r;
  const body = await r.text();
  // The sign-in page is safe to keep; pages after it are the kids' records: keep them out of the repo
  writeFileSync(`${process.env.OUT}/${String(++n).padStart(2, '0')}-${new URL(url).pathname.replace(/\W+/g, '_')}.html`, body);
  return new Response(r.status === 204 || r.status === 304 || (r.status >= 300 && r.status < 400) ? null : body, { status: r.status, headers: r.headers });
};

const students = await scrape({ base: 'https://cie.powerschool.com', account, password, fetchFn });
console.log(JSON.stringify(students, null, 2));
console.log(`\n${message(students, new Map(), 'today')}`);
