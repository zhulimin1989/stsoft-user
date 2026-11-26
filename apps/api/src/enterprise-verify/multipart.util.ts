import { BadRequestException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

/**
 * 极简 multipart/form-data 单文件解析（不引入 @fastify/multipart 依赖）。
 *
 * 依赖 main.ts 注册的 multipart content-type parser：把整段 body 缓冲为 Buffer 挂到 request.body。
 * 只取第一个 filename 字段（营业执照单文件），忽略其余文本字段。大小上限由业务层（file service）+
 * Fastify bodyLimit 双重兜底。
 */
export interface ParsedFilePart {
  filename: string;
  contentType: string | undefined;
  body: Buffer;
}

interface MultipartCarrier {
  body?: unknown;
  headers: Record<string, unknown>;
}

export async function parseSingleFileMultipart(req: FastifyRequest): Promise<ParsedFilePart> {
  const carrier = req as unknown as MultipartCarrier;
  const contentTypeHeader = String(carrier.headers['content-type'] ?? '');
  if (!contentTypeHeader.toLowerCase().includes('multipart/form-data')) {
    throw new BadRequestException('请以 multipart/form-data 上传营业执照');
  }
  const boundaryMatch = contentTypeHeader.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  const boundary = (boundaryMatch?.[1] ?? boundaryMatch?.[2] ?? '').trim();
  if (!boundary) throw new BadRequestException('multipart boundary 缺失');

  const raw = toBuffer(carrier.body);
  if (!raw || raw.length === 0) throw new BadRequestException('上传内容为空');

  const part = extractFirstFilePart(raw, boundary);
  if (!part) throw new BadRequestException('未找到上传文件');
  return part;
}

function toBuffer(body: unknown): Buffer | null {
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === 'string') return Buffer.from(body, 'binary');
  if (body instanceof Uint8Array) return Buffer.from(body);
  return null;
}

function extractFirstFilePart(raw: Buffer, boundary: string): ParsedFilePart | null {
  const delimiter = Buffer.from(`--${boundary}`);
  const segments = splitBuffer(raw, delimiter);
  for (const segment of segments) {
    // 每段：headers\r\n\r\n body\r\n
    const headerEnd = indexOfDouble(segment);
    if (headerEnd < 0) continue;
    const headerText = segment.slice(0, headerEnd).toString('utf8');
    if (!/content-disposition:/i.test(headerText)) continue;
    const filenameMatch = headerText.match(/filename="?([^"\r\n]+)"?/i);
    if (!filenameMatch) continue; // 非文件字段
    const filename = filenameMatch[1].trim();
    const ctMatch = headerText.match(/content-type:\s*([^\r\n]+)/i);
    const contentType = ctMatch ? ctMatch[1].trim() : undefined;
    let body = segment.slice(headerEnd + 4);
    // 去掉尾部 \r\n
    if (body.length >= 2 && body[body.length - 2] === 0x0d && body[body.length - 1] === 0x0a) {
      body = body.slice(0, body.length - 2);
    }
    return { filename, contentType, body };
  }
  return null;
}

function splitBuffer(buf: Buffer, delimiter: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let start = 0;
  while (start < buf.length) {
    const idx = buf.indexOf(delimiter, start);
    if (idx < 0) {
      out.push(buf.slice(start));
      break;
    }
    if (idx > start) out.push(buf.slice(start, idx));
    start = idx + delimiter.length;
    // 跳过分隔符后的 \r\n
    if (buf[start] === 0x0d && buf[start + 1] === 0x0a) start += 2;
  }
  return out;
}

function indexOfDouble(buf: Buffer): number {
  // \r\n\r\n
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a && buf[i + 2] === 0x0d && buf[i + 3] === 0x0a) {
      return i;
    }
  }
  return -1;
}
