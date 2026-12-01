import { NextResponse } from "next/server";
import { z } from "zod";
import { supabase } from "@/lib/supabase";

const MIME_TYPES = ["application/pdf", "image/jpeg", "image/png"];
const MAX_BYTES = 3 * 1024 * 1024;
const noStore = { "Cache-Control": "private, no-store" };
const query = z.object({
  check: z.uuid(),
  kind: z.enum(["oxygen", "registration"]),
  file: z.string().regex(/^[a-f0-9-]{36}--[A-Za-z0-9_.-]{1,120}$/).optional(),
});

function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: noStore });
}

async function handle(request: Request, upload: boolean) {
  if (upload) {
    const origin = request.headers.get("origin");
    if (!origin || (origin !== new URL(request.url).origin &&
        !(request.headers.get("sec-fetch-site") === "same-origin" && /^https?:\/\//.test(origin)))) {
      return error("Invalid request origin.", 403);
    }
  }
  const input = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!input.success) return error("Invalid attachment location.", 400);
  const { check, kind, file } = input.data;
  const db = await supabase();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return error("Sign in required.", 401);
  const { data: record } = await db.from("kit_checks").select("id").eq("id", check).maybeSingle();
  if (!record) return error("Kit check unavailable.", 404);

  const storage = db.storage.from("kit-check-attachments");
  const folder = `${check}/${kind}`;
  if (upload) {
    if (Number(request.headers.get("content-length")) > MAX_BYTES + 65536) return error("Maximum file size is 3 MB.", 413);
    const form = await request.formData().catch(() => null);
    const document = form?.get("file");
    if (!(document instanceof File) || !document.size || document.size > MAX_BYTES || !MIME_TYPES.includes(document.type)) {
      return error("Choose a PDF, JPG or PNG up to 3 MB.", 400);
    }
    const label = document.name.replace(/[^A-Za-z0-9_.-]+/g, "_").slice(-120) || "document";
    const name = `${crypto.randomUUID()}--${label}`;
    const { error: storageError } = await storage.upload(`${folder}/${name}`, document, { contentType: document.type });
    if (storageError) return error("Upload failed. Check that the check setup migration is installed and try again.", 502);
    return NextResponse.json({ name }, { status: 201, headers: noStore });
  }
  if (file) {
    const { data, error: storageError } = await storage.download(`${folder}/${file}`);
    if (storageError || !data) return error("Attachment unavailable.", 404);
    return new Response(data, { headers: {
      ...noStore,
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${file.slice(38)}"`,
      "X-Content-Type-Options": "nosniff",
    } });
  }
  const names: string[] = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error: storageError } = await storage.list(folder, { limit: 100, offset, sortBy: { column: "name", order: "asc" } });
    if (storageError) return error("Attachments unavailable. Check that the check setup migration is installed.", 502);
    names.push(...data.filter(entry => entry.id).map(entry => entry.name));
    if (data.length < 100) break;
  }
  return NextResponse.json({ names }, { headers: noStore });
}

export function GET(request: Request) { return handle(request, false); }
export function POST(request: Request) { return handle(request, true); }
