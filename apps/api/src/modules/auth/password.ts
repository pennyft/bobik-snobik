import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../../lib/http.js';

const saltBytes = 16;
const tagLength = 32;
let running = 0;
const format = 'argon2id-v19-m19456-t2-p1';

async function digest(password: string, nonce: Buffer) {
  if (running >= 4) throw new ApiError(429, 'BUSY', 'Повторите попытку позже');
  running++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      argon2(
        'argon2id',
        {
          message: password,
          nonce,
          tagLength,
          memory: 19456,
          passes: 2,
          parallelism: 1,
        },
        (error, value) => (error ? reject(error) : resolve(value)),
      );
    });
  } finally {
    running--;
  }
}

export const temporaryPassword = () => randomBytes(24).toString('base64url');

export async function hashPassword(password: string) {
  const salt = randomBytes(saltBytes);
  return [
    format,
    salt.toString('hex'),
    (await digest(password, salt)).toString('hex'),
  ].join('$');
}

export async function verifyPassword(password: string, encoded?: string) {
  const [algorithm, salt, hash] = encoded?.split('$') ?? [];
  const valid =
    algorithm === format &&
    salt?.length === saltBytes * 2 &&
    hash?.length === tagLength * 2;
  const expected = valid ? Buffer.from(hash, 'hex') : Buffer.alloc(tagLength);
  const nonce = valid ? Buffer.from(salt, 'hex') : Buffer.alloc(saltBytes);
  const actual = await digest(
    password,
    nonce.length === saltBytes ? nonce : Buffer.alloc(saltBytes),
  );
  return Boolean(
    valid && expected.length === tagLength && timingSafeEqual(expected, actual),
  );
}
