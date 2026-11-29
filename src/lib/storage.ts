import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { config, storageRemote } from '../config.ts';

/**
 * Stockage des documents : bucket privé Supabase Storage (production / Vercel)
 * ou disque local (développement). La clé service_role ne quitte jamais le serveur.
 */
const objectUrl = (name: string) => `${config.supabase.url}/storage/v1/object/${config.supabase.bucket}/${encodeURIComponent(name)}`;
const headers = () => ({ Authorization: `Bearer ${config.supabase.serviceKey}`, apikey: config.supabase.serviceKey });
const localPath = (name: string) => {
  if (!/^[0-9a-f-]{36}$/.test(name)) throw new Error('Nom de fichier invalide');
  return path.join(config.documentsDir, name);
};

export async function putFile(name: string, data: Buffer, mime: string): Promise<void> {
  if (!storageRemote()) {
    mkdirSync(config.documentsDir, { recursive: true });
    writeFileSync(localPath(name), data, { mode: 0o600 });
    return;
  }
  const res = await fetch(objectUrl(name), {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': mime, 'x-upsert': 'false' },
    body: new Uint8Array(data),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Stockage : échec de l'envoi (${res.status} ${await res.text()})`);
}

export async function getFile(name: string): Promise<Buffer | null> {
  if (!storageRemote()) {
    try {
      return readFileSync(localPath(name));
    } catch {
      return null;
    }
  }
  const res = await fetch(objectUrl(name), { headers: headers(), signal: AbortSignal.timeout(30_000) });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`Stockage : échec du téléchargement (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

export async function deleteFiles(names: string[]): Promise<void> {
  if (!names.length) return;
  if (!storageRemote()) {
    for (const n of names) rmSync(localPath(n), { force: true });
    return;
  }
  const res = await fetch(`${config.supabase.url}/storage/v1/object/${config.supabase.bucket}`, {
    method: 'DELETE',
    headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: names }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Stockage : échec de la suppression (${res.status})`);
}
