import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { bagColour } from "./bag-colour";
import { expiryText } from "./check-workflow";
import { replacedItemRows } from "./check-document-data";
import { euros, quantities } from "./rules";
import type { Workspace } from "./types";
import { checkItemsInWorkbookOrder } from "./workbook-order";

export const checkPdfTitles = {
  directory: "Kit directory",
  certificate: "Draft certificate of conformity",
  replaced: "Replaced items",
} as const;
export type CheckPdfType = keyof typeof checkPdfTitles;

const ink = rgb(.09,.18,.21);
const muted = rgb(.30,.39,.42);
const pale = rgb(.93,.96,.95);
const white = rgb(1,1,1);
const margin = 36;

function compatible(value: unknown, font: PDFFont) {
  return [...String(value ?? "").replace(/[\r\n\t]+/g," ")].map(character => {
    try { font.encodeText(character); return character; }
    catch { return "?"; }
  }).join("");
}

function wrap(value: unknown, width: number, font: PDFFont, size: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of compatible(value,font).trim().split(/\s+/)) {
    if (line && font.widthOfTextAtSize(`${line} ${word}`,size)>width) {
      lines.push(line);
      line = "";
    }
    if (line) line += " ";
    for (const character of word) {
      if (line && font.widthOfTextAtSize(line+character,size)>width) {
        lines.push(line);
        line="";
      }
      line += character;
    }
  }
  return [...lines,line];
}

export async function buildCheckPdf(data: Workspace, checkId: string, kind: CheckPdfType) {
  const check = data.kit_checks.find(row=>row.id===checkId);
  if (!check) throw new Error("Kit check not found.");
  const vessel = data.vessels.find(row=>row.id===check.vessel_id);
  const client = data.clients.find(row=>row.id===check.client_id);
  const template = data.kit_templates.find(row=>row.id===check.template_id);
  const workflow = check.attributes?.workflow as Record<string,unknown> | undefined;
  const document = await PDFDocument.create();
  const normal = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const [width,height] = kind==="certificate" ? [595,842] : [842,595];
  const contentWidth = width-margin*2;
  document.setTitle(checkPdfTitles[kind]);
  document.setAuthor("Marine Medical Antibes");
  let page = document.addPage([width,height]);
  let y = 0;
  function draw(value: unknown,x:number,baseline:number,size=10,font=normal,color=ink) {
    page.drawText(compatible(value,font),{x,y:baseline,size,font,color});
  }
  function header() {
    page.drawRectangle({x:0,y:height-112,width,height:112,color:ink});
    draw("MARINE MEDICAL ANTIBES",margin,height-28,10,bold,white);
    draw(checkPdfTitles[kind],margin,height-62,24,bold,white);
    const details = wrap(vessel?.name || "Vessel not recorded",contentWidth,normal,12);
    details.slice(0,2).forEach((line,index)=>draw(line,margin,height-83-index*15,12,normal,white));
    y=height-136;
    draw(`Check date ${check!.check_date}   |   Coverage until ${check!.valid_until}   |   Crew ${check!.crew}`,margin,y,10,normal,muted);
    y-=24;
  }
  function nextPage() {
    page=document.addPage([width,height]);
    header();
  }
  header();

  if (kind==="certificate") {
    page.drawRectangle({x:margin,y:y-34,width:contentWidth,height:36,color:rgb(1,.93,.83)});
    draw("DRAFT / NOT ISSUED",margin+12,y-20,13,bold);
    y-=62;
    const fields = [
      ["Vessel",vessel?.name],["Client",client?.name],["Registration flag",vessel?.flag_state],
      ["Kit template",template?.name],["Template version",template?.version],
      ["Certificate reference",workflow?.certificate_number],["Assessor",workflow?.assessor??check.attributes?.assessor],
    ];
    for (const [label,value] of fields) {
      const lines=wrap(value||"Pending",contentWidth-155,normal,11);
      if(y<90+lines.length*15)nextPage();
      draw(label,margin,y,10,bold);
      lines.forEach((line,index)=>draw(line,margin+155,y-index*15,11));
      y-=Math.max(32,lines.length*15+8);
    }
    if(y<125)nextPage();
    draw("Assessor signature",margin,y-18,10,bold);
    page.drawLine({start:{x:margin+150,y:y-20},end:{x:width-margin,y:y-20},thickness:.6,color:muted});
    draw("For review before signing and issuing.",margin,y-51,10,normal,muted);
  } else {
    const columns = kind==="directory" ?
      [["Item ID",125],["Item",240],["Pack breakdown",135],["Packs",55],["Expiry groups",215]] as const :
      [["Item ID",110],["Item",245],["Kept",55],["Removed",60],["To add",62],["Supplied",60],["Price / pack",85],["Planned value",93]] as const;
    function tableHeader() {
      page.drawRectangle({x:margin,y:y-19,width:contentWidth,height:23,color:pale});
      let x=margin;
      for (const [label,columnWidth] of columns) {
        draw(label,x+6,y-10,9,bold);
        x+=columnWidth;
      }
      y-=21;
    }
    const items = checkItemsInWorkbookOrder(data,check.id);
    const rows = kind==="directory" ? items.map(item=>{
      const batches=data.batches.filter(batch=>batch.check_item_id===item.id&&!batch.voided_at&&batch.kind!=="removed");
      return { bag:item.location, colour:bagColour(item), values:[
        item.attributes?.item_id||item.source_code,item.description,item.pack_description,
        quantities(item,data.batches).final,batches.map(batch=>`${batch.quantity} x ${batch.no_expiry?"NED":expiryText(batch.expiry)}`).join("; ")||"—",
      ]};
    }) : replacedItemRows(data,check.id).map(([id,item,bag,kept,removed,needed,supplied,price,total])=>({
      bag:String(bag),colour:bagColour({location:String(bag)}),
      values:[id,item,kept,removed,needed,supplied,euros(Number(price)),euros(Number(total))],
    }));
    tableHeader();
    if (!rows.length) draw(kind==="directory"?"No kit items recorded.":"No replaced items recorded.",margin+6,y-20);
    let bag: string | undefined;
    function badge(label:string,hex:string) {
      const channels = hex.slice(1).match(/../g)!.map(value=>parseInt(value,16)/255);
      page.drawRectangle({x:margin+6,y:y-13,width:8,height:8,color:rgb(channels[0],channels[1],channels[2])});
      const lines=wrap(label||"Unassigned bag",contentWidth-30,bold,10);
      lines.forEach((line,index)=>draw(line,margin+21,y-12-index*13,10,bold));
      y-=20+(lines.length-1)*13;
    }
    for (const row of rows) {
      const wrapped=row.values.map((value,index)=>wrap(value,columns[index][1]-12,normal,9));
      const count=Math.max(...wrapped.map(lines=>lines.length));
      if(bag!==row.bag || y<70) {
        if(y<95){nextPage();tableHeader();}
        bag=row.bag;
        badge(bag,row.colour);
      }
      for(let segment=0;segment<count;segment++){
        if(y<59){nextPage();tableHeader();badge(bag,row.colour);}
        let x=margin;
        for(const [index,lines] of wrapped.entries()){
          if(lines[segment])draw(lines[segment],x+6,y-11,9);
          x+=columns[index][1];
        }
        y-=12;
      }
      page.drawLine({start:{x:margin,y:y-2},end:{x:width-margin,y:y-2},thickness:.35,color:rgb(.83,.88,.87)});
      y-=6;
    }
  }
  const pages=document.getPages();
  pages.forEach((sheet,index)=>{
    page=sheet;
    draw(kind==="certificate"?"DRAFT / NOT ISSUED":"Marine Medical Antibes",margin,22,9,normal,muted);
    draw(`${index+1} / ${pages.length}`,width-margin-45,22,9,normal,muted);
  });
  return document.save();
}
