// Adds authenticator codes to the Auth emulator, which only knows SMS codes.
// It passes everything on, and turns authenticator requests into SMS ones after
// checking the code itself. Only for made-up data on this computer.
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { PROJECT } from './helpers.js';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PERIOD = 30;

/** The code an authenticator app shows for this key (RFC 6238). */
export function codeFor(secret, time = Date.now()) {
  const bits = [...secret].map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 1000 / PERIOD)));
  const hash = createHmac('sha1', key).update(counter).digest();
  const offset = hash.at(-1) & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const isValid = (secret, code) =>
  Boolean(secret) &&
  [-1, 0, 1].some((step) => codeFor(secret, Date.now() + step * PERIOD * 1000) === code);

/** Starts it on `port`, in front of the Auth emulator at `target`. */
export async function startTwoStep(target, port) {
  const pending = new Map(); // Setups in progress: session to key and phone.
  const secrets = new Map(); // Finished setups: made-up phone number to key.
  const phones = new Map(); // Second step ID to made-up phone number.
  let nextPhone = 254790000000;

  const send = async (request, path, body) => {
    const headers = { 'content-type': 'application/json' };
    for (const name of ['authorization', 'origin', 'x-client-version', 'x-firebase-gmpid']) {
      if (request.headers[name]) headers[name] = request.headers[name];
    }
    const response = await fetch(target + path, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const refuse = (message) => ({ status: 400, body: { error: { code: 400, message } } });
  const smsCode = async (sessionInfo) => {
    const response = await fetch(`${target}/emulator/v1/projects/${PROJECT}/verificationCodes`);
    const { verificationCodes } = await response.json();
    return verificationCodes.find((item) => item.sessionInfo === sessionInfo).code;
  };

  async function handle(request, body) {
    const path = request.url;
    if (path.includes('mfaEnrollment:start') && body.totpEnrollmentInfo) {
      const phoneNumber = `+${nextPhone++}`;
      const started = await send(request, path, {
        idToken: body.idToken,
        phoneEnrollmentInfo: { phoneNumber },
      });
      if (started.status !== 200) return started;
      const { sessionInfo } = started.body.phoneSessionInfo;
      const secret = [...randomBytes(32)].map((byte) => ALPHABET[byte % 32]).join('');
      pending.set(sessionInfo, { secret, phoneNumber });
      return {
        status: 200,
        body: {
          totpSessionInfo: {
            sharedSecretKey: secret,
            verificationCodeLength: 6,
            hashingAlgorithm: 'SHA1',
            periodSec: PERIOD,
            sessionInfo,
            finalizeEnrollmentTime: new Date(Date.now() + 5 * 60000).toISOString(),
          },
        },
      };
    }
    if (path.includes('mfaEnrollment:finalize') && body.totpVerificationInfo) {
      const { sessionInfo, verificationCode } = body.totpVerificationInfo;
      const setup = pending.get(sessionInfo);
      if (!isValid(setup?.secret, verificationCode)) return refuse('INVALID_CODE');
      const finished = await send(request, path, {
        idToken: body.idToken,
        displayName: body.displayName,
        phoneVerificationInfo: { sessionInfo, code: await smsCode(sessionInfo) },
      });
      if (finished.status === 200) secrets.set(setup.phoneNumber, setup.secret);
      return finished;
    }
    if (path.includes('mfaSignIn:finalize') && body.totpVerificationInfo) {
      const { mfaPendingCredential, mfaEnrollmentId, totpVerificationInfo } = body;
      const secret = secrets.get(phones.get(mfaEnrollmentId));
      if (!isValid(secret, totpVerificationInfo.verificationCode)) return refuse('INVALID_CODE');
      const started = await send(request, path.replace(':finalize', ':start'), {
        mfaPendingCredential,
        mfaEnrollmentId,
        phoneSignInInfo: {},
      });
      if (started.status !== 200) return started;
      const { sessionInfo } = started.body.phoneResponseInfo;
      return send(request, path, {
        mfaPendingCredential,
        phoneVerificationInfo: { sessionInfo, code: await smsCode(sessionInfo) },
      });
    }
    return null;
  }

  /** Shows the made-up phones as authenticator apps. */
  const relabel = (info) => {
    const phone = [...secrets.keys()].find((number) => number.slice(-4) === info.phoneInfo?.slice(-4));
    if (!phone) return info;
    phones.set(info.mfaEnrollmentId, phone);
    const { phoneInfo, ...rest } = info;
    return { ...rest, totpInfo: {} };
  };

  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      const isJson = request.headers['content-type']?.includes('json') && raw.length > 0;
      const handled = isJson && (await handle(request, JSON.parse(raw)));
      let status, text;
      let headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*' };
      if (handled) {
        status = handled.status;
        text = JSON.stringify(handled.body);
      } else {
        const { host, connection, 'content-length': length, ...rest } = request.headers;
        const passed = await fetch(target + request.url, {
          method: request.method,
          headers: rest,
          body: ['GET', 'HEAD'].includes(request.method) ? undefined : raw,
        });
        status = passed.status;
        text = await passed.text();
        headers = Object.fromEntries(passed.headers);
        for (const name of ['content-length', 'content-encoding', 'transfer-encoding', 'connection']) {
          delete headers[name];
        }
        if (text.includes('"mfaInfo"')) {
          const body = JSON.parse(text);
          for (const holder of [body, ...(body.users || [])]) {
            if (holder.mfaInfo) holder.mfaInfo = holder.mfaInfo.map(relabel);
          }
          text = JSON.stringify(body);
        }
      }
      response.writeHead(status, headers).end(status === 204 ? undefined : text);
    } catch (error) {
      console.error('Two-step stand-in:', error.message);
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject).listen(port, '127.0.0.1', resolve);
  });
  return server;
}
