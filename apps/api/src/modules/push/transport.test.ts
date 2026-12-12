import { expect, it } from 'vitest';
import { pushEndpoint } from './transport.js';

it('принимает только HTTPS URL известных поставщиков Web Push', () => {
  for (const url of [
    'https://fcm.googleapis.com/fcm/send/token',
    'https://web.push.apple.com/token',
    'https://updates.push.services.mozilla.com/wpush/v2/token',
    'https://wns2-par02p.notify.windows.com/token',
  ])
    expect(pushEndpoint(url)).toBeDefined();
  for (const url of [
    'http://fcm.googleapis.com/fcm/send/token',
    'https://fcm.googleapis.com.evil.example/fcm/send/token',
    'https://fcm.googleapis.com@127.0.0.1/token',
    'https://user@fcm.googleapis.com/fcm/send/token',
    'https://fcm.googleapis.com:9999/fcm/send/token',
    'https://[::1]/token',
    'https://169.254.169.254/token',
    'https://fcm.googleapis.com/fcm/send/token#secret',
  ])
    expect(pushEndpoint(url)).toBeUndefined();
});
