// Shared HTTP client + local session storage for the CLI and MCP server.
import fs from 'node:fs';
import path from 'node:path';

export class ApiError extends Error {
  constructor(code, message, hint, status) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.status = status;
  }
}

export const DEFAULT_URL = 'http://127.0.0.1:7777';

export function sessionFile(name) {
  return path.resolve('.agent-doudizhu', `${name}.json`);
}

export function loadSession(name) {
  try {
    return JSON.parse(fs.readFileSync(sessionFile(name), 'utf8'));
  } catch {
    return null;
  }
}

export function saveSession(name, data) {
  const file = sessionFile(name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  return file;
}

export async function api(baseUrl, pathname, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers['x-seat-token'] = token;
  let res;
  try {
    res = await fetch(baseUrl + pathname, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new ApiError('SERVICE_DOWN', `无法连接服务 ${baseUrl}`, '先运行 dou serve', 0);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok || (data && data.ok === false)) {
    const err = data?.error || {};
    throw new ApiError(
      err.code || `HTTP_${res.status}`,
      err.message || `请求失败（HTTP ${res.status}）`,
      err.hint,
      res.status,
    );
  }
  return data ?? {};
}
