import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList } from 'node:net';
import webPush from 'web-push';

const providers = [
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^(?:[a-z0-9-]+\.)?notify\.windows\.com$/,
  /^(?:[a-z0-9-]+\.)?push\.apple\.com$/,
];
const nonPublic = new BlockList();
const resolver = new Resolver({ timeout: 1000, tries: 2 });
for (const [ip, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  nonPublic.addSubnet(ip, bits);

export function pushEndpoint(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      url.href === value &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.pathname !== '/' &&
      providers.some((pattern) => pattern.test(url.hostname))
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

export type Vapid = { subject: string; publicKey: string; privateKey: string };

export async function sendPush(
  vapid: Vapid,
  subscription: { endpoint: string; p256dh: string; auth: string },
  path: string,
) {
  const endpoint = pushEndpoint(subscription.endpoint);
  if (!endpoint) return 400;
  const addresses = await resolver.resolve4(endpoint.hostname);
  const address = addresses[0];
  if (!address || addresses.some((ip) => nonPublic.check(ip))) return 400;
  const details = webPush.generateRequestDetails(
    {
      endpoint: subscription.endpoint,
      keys: { p256dh: subscription.p256dh, auth: subscription.auth },
    },
    JSON.stringify({ title: 'Новая операция учёта', path }),
    { vapidDetails: vapid, TTL: 300 },
  );
  // TLS verifies the original provider hostname. Connect only to the IP already checked above.
  // A 3xx response is returned as an error by the worker and is never followed.
  return new Promise<number>((resolve, reject) => {
    const outgoing = request(
      endpoint,
      {
        method: 'POST',
        headers: details.headers,
        agent: false,
        family: 4,
        lookup: (_hostname, _options, callback) => callback(null, address, 4),
        signal: AbortSignal.timeout(5000),
      },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 503);
      },
    );
    outgoing.on('error', reject);
    outgoing.end(details.body);
  });
}
