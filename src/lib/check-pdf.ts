import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { bagColour } from "./bag-colour";
import { directoryHeaders, directoryRows, replacedItemRows } from "./check-document-data";
import { crewBand, euros } from "./rules";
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
const navy = rgb(.10,.15,.27);
const red = rgb(.72,.01,.01);
const contact = "16 Avenue Thiers, 06600 Antibes, France · Port Vauban · info@marinemedantibes.com · +33 (0) 4 92 93 05 61";
export const checkPrintAssets = {logo:"/print/marine-medical-logo.png",qr:"/print/kit-directory-qr.png"};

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

export async function buildCheckPdf(data: Workspace, checkId: string, kind: CheckPdfType, assets: {logo?:Uint8Array; qr?:Uint8Array} = {}) {
  const check = data.kit_checks.find(row=>row.id===checkId);
  if (!check) throw new Error("Kit check not found.");
  const vessel = data.vessels.find(row=>row.id===check.vessel_id);
  const client = data.clients.find(row=>row.id===check.client_id);
  const template = data.kit_templates.find(row=>row.id===check.template_id);
  const workflow = check.attributes?.workflow as Record<string,unknown> | undefined;
  const document = await PDFDocument.create();
  const normal = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const logo=assets.logo ? await document.embedPng(assets.logo) : undefined;
  const qr=assets.qr&&kind==="directory" ? await document.embedPng(assets.qr) : undefined;
  const [width,height] = kind==="certificate" ? [595,842] : kind==="directory" ? [1191,842] : [842,595];
  const contentWidth = width-margin*2;
  document.setTitle(checkPdfTitles[kind]);
  document.setAuthor("Marine Medical Antibes");
  let page = document.addPage([width,height]);
  let y = 0;
  function draw(value: unknown,x:number,baseline:number,size=10,font=normal,color=ink) {
    page.drawText(compatible(value,font),{x,y:baseline,size,font,color});
  }
  function centred(value: unknown,baseline:number,size:number,font=normal,color=ink) {
    const text=compatible(value,font);
    draw(text,(width-font.widthOfTextAtSize(text,size))/2,baseline,size,font,color);
  }
  function header() {
    page.drawRectangle({x:0,y:height-82,width,height:82,color:kind==="certificate"?red:navy});
    if (logo) {
      const size=logo.scaleToFit(206,48);
      page.drawImage(logo,{x:(width-size.width)/2,y:height-13-size.height,...size});
    } else centred("MARINE MEDICAL ANTIBES",height-43,16,bold,white);
    page.drawRectangle({x:0,y:height-82,width,height:18,color:navy});
    centred(contact,height-76,kind==="certificate"?8:10,normal,white);
    const details = wrap(vessel?.name || "Vessel not recorded",contentWidth-180,bold,23);
    details.slice(0,2).forEach((line,index)=>centred(line,height-113-index*23,23,bold,navy));
    const titleY=height-(details.length>1?158:137);
    centred(checkPdfTitles[kind].toUpperCase(),titleY,13,bold,navy);
    y=titleY-20;
    if(qr) {
      const size=qr.scaleToFit(92,120);
      page.drawImage(qr,{x:margin,y:y-17,...size});
      page.drawImage(qr,{x:width-margin-size.width,y:y-17,...size});
    }
    centred(`Check date ${check!.check_date}   |   Coverage until ${check!.valid_until}   |   Crew ${check!.crew}`,y,10,normal,muted);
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
      ["Framework / category",template&&`${template.framework} · ${template.category}`],
      ["Crew coverage",`Up to ${crewBand(check.crew)} crew`],
      ["Workbook reference",checkItemsInWorkbookOrder(data,check.id).find(item=>typeof item.attributes?.regulation_basis==="string")?.attributes?.regulation_basis],
      ["Issue date","Pending"],["Coverage expiry",check.valid_until],
    ];
    for (const [label,value] of fields) {
      const lines=wrap(value||"Pending",contentWidth-155,normal,11);
      if(y<90+lines.length*15)nextPage();
      draw(label,margin,y,10,bold);
      lines.forEach((line,index)=>draw(line,margin+155,y-index*15,11));
      y-=Math.max(32,lines.length*15+8);
    }
    if(y<125)nextPage();
    const signatureWidth=contentWidth*.54, stampX=margin+signatureWidth+16;
    page.drawRectangle({x:margin,y:y-48,width:signatureWidth,height:48,borderWidth:.6,borderColor:muted});
    page.drawRectangle({x:stampX,y:y-48,width:contentWidth-signatureWidth-16,height:48,borderWidth:.6,borderColor:muted});
    draw("Assessor signature",margin+8,y-15,10,bold);
    draw("Official stamp",stampX+8,y-15,10,bold);
  } else {
    const columns = kind==="directory" ?
      directoryHeaders.map((label,index)=>[label,[96,142,108,165,161,38,104,100,85,120][index]] as const) :
      [["Item ID",110],["Item",245],["Kept",55],["Removed",60],["To add",62],["Supplied",60],["Price / pack",85],["Planned value",93]] as const;
    function tableHeader() {
      page.drawRectangle({x:margin,y:y-19,width:contentWidth,height:23,color:kind==="directory"?navy:pale});
      let x=margin;
      for (const [label,columnWidth] of columns) {
        draw(label,x+6,y-10,9,bold,kind==="directory"?white:ink);
        x+=columnWidth;
      }
      y-=21;
    }
    const rows = kind==="directory" ? directoryRows(data,check.id).map(row=>({...row,bag:`${row.group} · ${row.bag}`})) :
      replacedItemRows(data,check.id).map(([id,item,bag,kept,removed,needed,supplied,price,total])=>({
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
