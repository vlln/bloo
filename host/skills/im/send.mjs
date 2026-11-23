#!/usr/bin/env node
// 一个入口，通道当参数：node send.mjs --channel <通道> <命令> [选项]
//
// 加一个通道 = 在下面的 channels 里加一个分支 + 加一份 references/<channel>.md。
// 通道自己负责：认地址、找凭据、发。
//
// 现在的通道：dingtalk（见 references/dingtalk.md）

import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

function fail(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  error.extra = extra;
  throw error;
}

function channelList() {
  return Object.entries(channels)
    .map(([id, channel]) => `${id}（references/${id}.md）`)
    .join('、');
}

function parseArgs(argv) {
  const rest = [...argv];
  let channel = null;
  const index = rest.indexOf('--channel');
  if (index !== -1) {
    channel = rest[index + 1];
    if (!channel || channel.startsWith('--')) fail('bad-args', '--channel 后面要跟通道名');
    rest.splice(index, 2);
  }
  const [command, ...tail] = rest;
  const options = {};
  for (let cursor = 0; cursor < tail.length; cursor += 1) {
    const token = tail[cursor];
    if (!token.startsWith('--')) fail('bad-args', `多余的参数：${token}`);
    const value = tail[cursor + 1];
    if (value === undefined || value.startsWith('--')) fail('bad-args', `${token} 缺少值`);
    options[token.slice(2)] = value;
    cursor += 1;
  }
  return { channel, command, options };
}

// ---- 跨通道共用的小工具 ----

async function requestJson(url, { body, headers = {}, signal } = {}) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body ?? {}),
      signal: signal ?? AbortSignal.timeout(30_000),
      redirect: 'error',
    });
  } catch (error) {
    if (error?.name === 'TimeoutError') fail('timeout', `请求超时：${url}`);
    fail('network', `请求没有到达：${error.message}`);
  }
  const text = await response.text();
  let value;
  try {
    value = text ? JSON.parse(text) : {};
  } catch {
    fail('bad-response', `返回了看不懂的响应（HTTP ${response.status}）：${text.slice(0, 200)}`);
  }
  if (!response.ok) {
    fail(value.code ?? `http-${response.status}`, value.message ?? text.slice(0, 200), {
      status: response.status,
      providerCode: value.code,
    });
  }
  return value;
}

// 长文字切成条：优先在换行处断开，换行太靠前就硬切。
function splitText(text, maxChars = 4000) {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];
  const chunks = [];
  let remaining = trimmed;
  while (remaining.length > maxChars) {
    let splitAt = remaining.lastIndexOf('\n', maxChars);
    if (splitAt < Math.floor(maxChars * 0.6)) splitAt = maxChars;
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).replace(/^\n+/, '');
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

// ---- 通道：钉钉 ----

// DSH_HOME 可能指着没接钉钉的 home，所以按目录找，不按变量找。
function dingtalkHome() {
  const candidates = [process.env.DSH_HOME, join(homedir(), '.whale-girl'), join(homedir(), '.dsh')]
    .filter(Boolean)
    .map((value) => resolve(value.replace(/^~/, homedir())));
  for (const home of candidates) {
    if (existsSync(join(home, 'integrations', 'dsh-dingtalk', 'config.json'))) return home;
  }
  fail('no-home', `没有找到接过钉钉机器人的 DSH home（找过：${candidates.join('、')}）`);
}

// .credentials.yaml 只有一层 map：refs:\n  KEY: value\nrecords:\n ...
function credentialRefs(text) {
  const refs = {};
  let inside = false;
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) {
      inside = line.startsWith('refs:');
      continue;
    }
    if (!inside) continue;
    const match = /^\s+([A-Za-z0-9_.-]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (!value) continue;
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    refs[match[1]] = value;
  }
  return refs;
}

const API = 'https://api.dingtalk.com';
const UPLOAD = 'https://oapi.dingtalk.com/media/upload';

const dingtalk = {
  label: '钉钉',

  async bot() {
    const home = dingtalkHome();
    const dir = join(home, 'integrations', 'dsh-dingtalk');
    let config;
    try {
      config = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8'));
    } catch (error) {
      fail('no-config', `读不到 ${join(dir, 'config.json')}（${error.code ?? error.message}）`);
    }
    const bot = config?.bots?.[0];
    if (!bot?.clientId) fail('no-bot', `${join(dir, 'config.json')} 里没有机器人`);
    let secret = process.env.DSH_DINGTALK_CLIENT_SECRET ?? '';
    const clientId = process.env.DSH_DINGTALK_CLIENT_ID ?? bot.clientId;
    if (!secret && bot.secretRef) {
      const refs = credentialRefs(await readFile(join(home, '.credentials.yaml'), 'utf8').catch(() => ''));
      secret = refs[bot.secretRef] ?? '';
    }
    if (!secret) fail('no-secret', `凭据 ${bot.secretRef ?? '(未配置)'} 没有值，也没有设置 DSH_DINGTALK_CLIENT_SECRET`);
    return { clientId, secret, dir };
  },

  address(value) {
    const match = /^(p2p|group):(\S+)$/.exec(String(value ?? '').trim());
    if (!match) fail('bad-to', `钉钉的地址是 p2p:<userId> 或 group:<openConversationId>，收到：${value}`);
    return { kind: match[1] === 'p2p' ? 'user' : 'group', id: match[2] };
  },

  async token({ clientId, secret }) {
    const value = await requestJson(`${API}/v1.0/oauth2/accessToken`, {
      body: { appKey: clientId, appSecret: secret },
    });
    if (!value.accessToken) fail('no-token', '钉钉没有返回访问令牌');
    return value.accessToken;
  },

  async post({ token, target, robotCode, msgKey, msgParam }) {
    const path = target.kind === 'group' ? '/v1.0/robot/groupMessages/send' : '/v1.0/robot/oToMessages/batchSend';
    return requestJson(`${API}${path}`, {
      headers: { 'x-acs-dingtalk-access-token': token },
      body: {
        robotCode,
        msgKey,
        msgParam: JSON.stringify(msgParam),
        ...(target.kind === 'group' ? { openConversationId: target.id } : { userIds: [target.id] }),
      },
    });
  },

  async chats() {
    const dir = join(dingtalkHome(), 'integrations', 'dsh-dingtalk', 'bots');
    for (const entry of await readdir(dir).catch(() => fail('no-bots', `${dir} 不存在`))) {
      let state;
      try {
        state = JSON.parse(await readFile(join(dir, entry, 'state.json'), 'utf8'));
      } catch {
        continue;
      }
      for (const [key, sessionId] of Object.entries(state.sessions ?? {})) {
        console.log(`${key}\t${sessionId}\t${entry}`);
      }
    }
  },

  async text({ options }) {
    console.log(JSON.stringify(await sendText(options)));
  },

  async sendText(options) {
    const bot = await dingtalk.bot();
    const target = dingtalk.address(options.to);
    const token = await dingtalk.token(bot);
    const chunks = splitText(options.text ?? '');
    if (chunks.length === 0) fail('empty-text', '没有可发的文字');
    const keys = [];
    for (const [index, chunk] of chunks.entries()) {
      const value = await dingtalk.post({
        token, target, robotCode: bot.clientId, msgKey: 'sampleText', msgParam: { content: chunk },
      });
      keys.push(value.processQueryKey ?? null);
      if (index < chunks.length - 1) await new Promise((r) => setTimeout(r, 200));
    }
    return { sent: true, parts: chunks.length, processQueryKeys: keys };
  },

  async upload({ token, path, type }) {
    const bytes = await readFile(path).catch(() => fail('no-file', `读不到文件：${path}`));
    const boundary = `----dsh${randomUUID()}`;
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="media"; filename="${basename(path)}"\r\n`
      + 'Content-Type: application/octet-stream\r\n\r\n',
      'utf8',
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    let response;
    try {
      response = await fetch(`${UPLOAD}?access_token=${encodeURIComponent(token)}&type=${type}`, {
        method: 'POST',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body: Buffer.concat([head, bytes, tail]),
        signal: AbortSignal.timeout(60_000),
        redirect: 'error',
      });
    } catch (error) {
      fail('upload-network', `上传没有到达钉钉：${error.message}`);
    }
    let value;
    try {
      value = JSON.parse(await response.text());
    } catch {
      fail('upload-bad-response', `上传返回了看不懂的响应（HTTP ${response.status}）`);
    }
    if (!response.ok || value.errcode !== 0 || !value.media_id) {
      fail(value.errcode ? `upload-${value.errcode}` : 'upload-failed', `上传失败：${value.errmsg ?? value.message ?? '没有 media_id'}`);
    }
    return value.media_id;
  },

  async image({ options }) {
    const bot = await dingtalk.bot();
    const target = dingtalk.address(options.to);
    const token = await dingtalk.token(bot);
    if (!options.file) fail('bad-args', '缺少 --file');
    if (options.caption) {
      const chunks = splitText(options.caption);
      for (const chunk of chunks) {
        await dingtalk.post({ token, target, robotCode: bot.clientId, msgKey: 'sampleText', msgParam: { content: chunk } });
      }
    }
    const mediaId = await dingtalk.upload({ token, path: options.file, type: 'image' });
    await dingtalk.post({ token, target, robotCode: bot.clientId, msgKey: 'sampleImageMsg', msgParam: { photoURL: mediaId } });
    console.log(JSON.stringify({ sent: true, kind: 'image', mediaId }));
  },

  async file({ options }) {
    const bot = await dingtalk.bot();
    const target = dingtalk.address(options.to);
    const token = await dingtalk.token(bot);
    if (!options.file) fail('bad-args', '缺少 --file');
    const mediaId = await dingtalk.upload({ token, path: options.file, type: 'file' });
    const fileName = basename(options.file);
    await dingtalk.post({
      token,
      target,
      robotCode: bot.clientId,
      msgKey: 'sampleFile',
      msgParam: { mediaId, fileName, fileType: extname(fileName).slice(1).toLowerCase() },
    });
    console.log(JSON.stringify({ sent: true, kind: 'file', mediaId, fileName }));
  },
};

const channels = { dingtalk };

export function sendText(options) {
  return dingtalk.sendText(options);
}

async function main() {
  const { channel, command, options } = parseArgs(process.argv.slice(2));
  if (!channel) fail('no-channel', `缺少 --channel。现有通道：${channelList()}`);
  const selected = channels[channel];
  if (!selected) fail('unknown-channel', `没有这个通道：${channel}。现有通道：${channelList()}`);
  if (!command) fail('no-command', '缺少命令。可用：chats / text / image / file');
  const run = selected[command];
  if (!['chats', 'text', 'image', 'file'].includes(command) || typeof run !== 'function') {
    fail('unknown-command', `通道 ${channel} 没有这个命令：${command}`);
  }
  await run({ options });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch((error) => {
  const payload = { sent: false, code: error.code ?? 'error', message: error.message };
  if (error.extra && Object.keys(error.extra).length > 0) payload.detail = error.extra;
  console.error(JSON.stringify(payload));
  process.exitCode = 1;
});
