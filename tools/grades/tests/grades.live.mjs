// Read-only checks against the deployed Grades: `npm run test:live`
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.AWS_PROFILE ??= 'ldoty';
process.env.AWS_REGION ??= 'us-east-1';
const SITE = 'https://grades.dot-y.co';
const config = await (await fetch(`${SITE}/config.json`)).json();

test('every API route refuses requests without a token', async () => {
  for (const [method, path] of [
    ['GET', '/grades'], ['GET', '/students/1/classes/1'], ['POST', '/students/1/notes'],
    ['PUT', '/students/1/notes/aaaaaaaaaaaa'], ['DELETE', '/students/1/notes/aaaaaaaaaaaa'],
  ]) {
    assert.equal((await fetch(config.apiUrl + path, { method })).status, 401, `${method} ${path}`);
  }
});

test('the deployed Lambda loads and does its own token check', async () => {
  const { LambdaClient, InvokeCommand } = await import('@aws-sdk/client-lambda');
  const out = await new LambdaClient({}).send(new InvokeCommand({
    FunctionName: 'family-grades-api',
    Payload: Buffer.from(JSON.stringify({ routeKey: 'GET /grades', headers: {} })),
  }));
  assert.equal(out.FunctionError, undefined, Buffer.from(out.Payload).toString());
  assert.equal(JSON.parse(Buffer.from(out.Payload).toString()).statusCode, 401);
});

test('the daily check’s last run worked', async () => {
  const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, GetCommand } = await import('@aws-sdk/lib-dynamodb');
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  const last = (await db.send(new GetCommand({ TableName: 'family-grades', Key: { pk: 'STATUS', sk: 'LAST' } }))).Item;
  assert.ok(last, 'no check has run');
  assert.equal(last.ok, true, last.error);
  assert.ok(Date.now() - Date.parse(last.at) < 2 * 86_400_000, `last check ${last.at}`);
});
