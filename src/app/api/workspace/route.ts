import { NextResponse } from "next/server";
import { loadWorkspace } from "@/lib/workspace";
import { supabase } from "@/lib/supabase";
import { parseCommand } from "@/lib/commands";
import { ZodError } from "zod";

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  // Next can report an internal URL when the browser uses a different local host.
  const sameOrigin = origin && (origin === new URL(request.url).origin ||
    (request.headers.get("sec-fetch-site") === "same-origin" && /^https?:\/\//.test(origin)));
  if (!sameOrigin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const timings: string[] = [];
  async function timed<T>(name: string, operation: () => PromiseLike<T>): Promise<T> {
    const start = performance.now();
    try { return await operation(); }
    finally { timings.push(`${name};dur=${(performance.now() - start).toFixed(1)}`); }
  }
  function saved(data: unknown) {
    return NextResponse.json(data, { headers: {
      "Cache-Control": "no-store",
      "Server-Timing": timings.join(", "),
    } });
  }
  try {
    const command = parseCommand(await request.json());
    const db = await supabase();
    const { data: { user } } = await timed("auth", () => db.auth.getUser());
    if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
    if (command.action === "share_reviewed_template_item") {
      const { error } = await db.rpc("share_reviewed_template_item", { payload: command.payload });
      if (error?.code === "PGRST202") return NextResponse.json({ error: "Apply the reviewed catalogue migration in Supabase first." }, { status: 503 });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return saved(await loadWorkspace({ db, user }));
    }
    if (["archive_kit_check", "restore_kit_check", "delete_kit_check"].includes(command.action)) {
      const { error } = await db.rpc("manage_kit_check", command);
      if (error?.code === "PGRST202") return NextResponse.json({ error: "Apply the kit-check lifecycle migration in Supabase first." }, { status: 503 });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json(await loadWorkspace({ db, user }), { headers: { "Cache-Control": "no-store" } });
    }
    if (command.action === "change_check_template") {
      const { error } = await db.rpc("change_check_template", { payload: command.payload });
      if (error?.code === "PGRST202") return NextResponse.json({ error: "Apply the check setup migration in Supabase first." }, { status: 503 });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json(await loadWorkspace({ db, user }), { headers: { "Cache-Control": "no-store" } });
    }
    if (["review_template_lines", "delete_template_lines", "publish_unreviewed_template"].includes(command.action)) {
      const { data, error } = await db.rpc("workspace_template_bulk", command);
      if (error?.code === "PGRST202") return NextResponse.json({ error: "Apply the template bulk actions migration in Supabase first." }, { status: 503 });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json(command.action === "publish_unreviewed_template" ? await loadWorkspace({ db, user }) : data, {
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (command.action === "delete_template" || (command.action === "save_template_item" && "share_price" in command.payload && command.payload.share_price)) {
      const { error } = await db.from("template_sell_prices").select("item_key").limit(0);
      if (error?.code === "PGRST205" || error?.code === "42P01") {
        return NextResponse.json({ error: "Apply the template shared prices migration in Supabase before using this action." }, { status: 503 });
      }
    }
    const directoryCommand = command.action.startsWith("update_") ||
      (command.action === "create_vessel" && ("new_client" in command.payload || !("client_id" in command.payload) || !command.payload.client_id));
    const catalogueCommand = ["assign_catalogue_item_id", "save_catalogue_product_code", "unlink_catalogue_product_code"].includes(command.action);
    const cappedLine = command.action === "save_template_item" && "attributes" in command.payload &&
      command.payload.attributes && Object.hasOwn(command.payload.attributes, "maximum_packs");
    const reorderedLine = command.action === "save_template_item" && "line_order" in command.payload && command.payload.line_order;
    const lineAttributes = command.action === "save_template_item" && "attributes" in command.payload
      ? command.payload.attributes : undefined;
    const profiledLine = typeof lineAttributes === "object" && lineAttributes !== null &&
      ["crew_packs", "primary_catalogue_product_id", "primary_supplier_id"].some(key => Object.hasOwn(lineAttributes, key));
    const priceScope = command.action === "save_template_item" && "price_scope" in command.payload ? command.payload.price_scope : undefined;
    const writeLegacy = () => profiledLine
      ? db.rpc("save_profiled_template_item", { payload: command.payload })
      : reorderedLine
      ? db.rpc("save_reordered_template_item", { payload: command.payload })
      : cappedLine
      ? db.rpc("save_capped_template_item", { payload: command.payload })
      : db.rpc(catalogueCommand ? "workspace_catalogue_command" : directoryCommand ? "workspace_directory_command" : "workspace_command", command);
    let usedPriceScope = !!priceScope;
    const { error } = await timed("write", async () => {
      if (!priceScope) return writeLegacy();
      const result = await db.rpc("save_catalogue_priced_template_item", { payload: command.payload });
      const hasLinkedCode = typeof lineAttributes === "object" && lineAttributes !== null &&
        Object.hasOwn(lineAttributes, "linked_kit_item_id");
      if (result.error?.code === "PGRST202" && priceScope === "line" && !hasLinkedCode) {
        usedPriceScope = false;
        return writeLegacy();
      }
      return result;
    });
    if (catalogueCommand && error?.code === "PGRST202") {
      return NextResponse.json({ error: "Apply the catalogue item codes migration in Supabase before saving links." }, { status: 503 });
    }
    if (usedPriceScope && error?.code === "PGRST202") {
      return NextResponse.json({ error: "Apply the catalogue price scopes migration before using the new pricing controls." }, { status: 503 });
    }
    if (profiledLine && error?.code === "PGRST202") {
      return NextResponse.json({ error: "Apply the template supplier and crew migration in Supabase first." }, { status: 503 });
    }
    if (reorderedLine && error?.code === "PGRST202") {
      return NextResponse.json({ error: "Apply the template line order migration in Supabase before saving a new position." }, { status: 503 });
    }
    if (cappedLine && error?.code === "PGRST202") {
      return NextResponse.json({ error: "Apply the template quantity caps migration in Supabase before saving a cap." }, { status: 503 });
    }
    if (directoryCommand && error?.code === "PGRST202") {
      return NextResponse.json({ error: "Apply the directory edits migration in Supabase before saving this change." }, { status: 503 });
    }
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    if (command.action === "save_template_item") {
      const { template_id, item_id, source_code, share_price } = command.payload as {
        template_id: string; item_id?: string; source_code: string; share_price?: boolean;
      };
      if (!share_price && priceScope !== "official" && request.headers.get("X-Workspace-Partial") === "template_lines") {
        if (reorderedLine) {
          const items = await timed("refresh_template", async () => {
            const rows = [];
            for (let offset = 0; ; offset += 500) {
              const { data, error: refreshError } = await db.from("template_items").select("*")
                .eq("template_id", template_id).order("id").range(offset, offset + 499);
              if (refreshError) throw new Error("Saved, but the template could not refresh. Reload Templates before editing again.");
              rows.push(...data);
              if (data.length < 500) return rows;
            }
          });
          return saved({ partial: "template_snapshot", template_id, items });
        }
        const query = db.from("template_items").select("*").eq("template_id", template_id);
        const { data: item, error: refreshError } = await timed("refresh_line", () =>
          (item_id ? query.eq("id", item_id) : query.eq("source_code", source_code)).single());
        if (refreshError || !item) throw new Error("Saved, but the line could not refresh. Reload Templates before editing again.");
        return saved({ partial: "template_lines", ids: [item.id], items: [item] });
      }
    }
    if(command.action==="save_line_slots"&&request.headers.get("X-Workspace-Partial")==="line"){
      const {item_id}=command.payload as {item_id:string};
      const [{data:item,error:itemError},{data:batches,error:batchError}]=await Promise.all([
        db.from("check_items").select("*").eq("id",item_id).single(),
        db.from("batches").select("*").eq("check_item_id",item_id).is("voided_at",null),
      ]);
      if(itemError||batchError)throw new Error("Saved, but this line could not refresh. Reload before editing again.");
      return NextResponse.json({partial:"line",item,batches},{headers:{"Cache-Control":"no-store"}});
    }
    return saved(await timed("refresh_workspace", () => loadWorkspace({ db, user })));
  } catch (error) {
    return NextResponse.json({ error: error instanceof ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : "Unable to save." }, { status: 400 });
  }
}
