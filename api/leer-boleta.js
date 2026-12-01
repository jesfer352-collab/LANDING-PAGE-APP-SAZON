// Sazón · Escáner de boletas
// Función de Vercel: POST /api/leer-boleta
// Recibe { image: "data:image/jpeg;base64,...", ingredientes: [["Papa amarilla|kg","kg"], ...] }
// Devuelve { ok, tienda, fecha, total, items: [{ texto, key, precio_unitario, cantidad, unidad, precio_total }] }
//
// Variables de entorno en Vercel (Settings → Environment Variables):
//   GEMINI_API_KEY  (obligatoria)  → se crea gratis en https://aistudio.google.com/apikey
//   GEMINI_MODEL    (opcional)     → por defecto "gemini-2.5-flash"

const MAX_IMAGE_CHARS = 3_000_000; // ~2.2 MB de imagen

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function buildPrompt(ingredientes) {
  const lista = ingredientes.map(([key, unidad]) => `- ${key}  (precio por ${unidad})`).join("\n");
  return `Eres un asistente que lee boletas y facturas de compras de Perú (supermercados como Plaza Vea, Tottus, Metro, Wong, Makro, mercados y bodegas).
Lee la imagen y extrae cada producto comprado.

Para cada producto, intenta relacionarlo con UNO de estos ingredientes de la app (usa la clave exacta, con la barra vertical):
${lista}

Reglas:
- "precio_unitario" es el precio en soles por la unidad que indica el ingrediente elegido:
  · kg: precio por kilo (si la boleta dice 0.750 KG a S/ 4.50, el precio por kg es 6.00).
  · unid: precio por unidad.
  · taza = 240 ml o 200 g aprox.; cda = 15 ml o 15 g; cdta = 5 ml o 5 g; l = litro; tarro = lata de 400 g aprox.
  · Si no puedes calcularlo con seguridad, pon "key": null.
- Si un producto no corresponde a ningún ingrediente de la lista (detergente, gaseosa, bolsa, etc.), pon "key": null.
- No inventes productos ni precios: si algo no se lee, no lo incluyas.
- "total" es el importe total pagado de la boleta (con IGV). Si no se ve, usa 0.
- Si la imagen no es una boleta o factura de compra, responde {"es_boleta": false}.

Responde SOLO con JSON con esta forma:
{"es_boleta": true, "tienda": "", "fecha": "DD/MM/AAAA", "total": 0,
 "items": [{"texto": "texto tal como aparece", "key": "Nombre|unidad" o null, "cantidad": 0, "unidad": "", "precio_total": 0, "precio_unitario": 0}]}`;
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Usa POST" });

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(500).json({ ok: false, error: "Falta configurar GEMINI_API_KEY en Vercel" });

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const image = String(body.image || "");
    const ingredientes = Array.isArray(body.ingredientes) ? body.ingredientes.slice(0, 600) : [];
    const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(image);
    if (!m) return res.status(400).json({ ok: false, error: "Falta la foto de la boleta" });
    if (image.length > MAX_IMAGE_CHARS) return res.status(413).json({ ok: false, error: "La foto es muy pesada" });
    if (!ingredientes.length) return res.status(400).json({ ok: false, error: "Faltan los ingredientes" });

    const valid = new Set(ingredientes.map((x) => x[0]));
    const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: buildPrompt(ingredientes) }, { inline_data: { mime_type: m[1], data: m[2] } }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.1 },
      }),
    });
    const g = await r.json();
    if (!r.ok) return res.status(502).json({ ok: false, error: "El lector de boletas no respondió. Intenta de nuevo." });

    const text = g?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "{}";
    let data;
    try { data = JSON.parse(text); } catch (e) { return res.status(502).json({ ok: false, error: "No pude entender la boleta" }); }
    if (data.es_boleta === false) return res.status(200).json({ ok: false, error: "La foto no parece una boleta de compra" });

    const num = (v) => { const n = parseFloat(String(v ?? "").replace(",", ".")); return isFinite(n) ? n : 0; };
    const items = (Array.isArray(data.items) ? data.items : []).slice(0, 120).map((it) => {
      const key = valid.has(it.key) ? it.key : null;
      let pu = num(it.precio_unitario);
      if (!(pu > 0 && pu < 1000)) pu = 0;
      return {
        texto: String(it.texto || "").slice(0, 80),
        key: key && pu > 0 ? key : null,
        precio_unitario: key && pu > 0 ? Math.round(pu * 100) / 100 : null,
        cantidad: num(it.cantidad), unidad: String(it.unidad || "").slice(0, 12), precio_total: num(it.precio_total),
      };
    });
    return res.status(200).json({
      ok: true,
      tienda: String(data.tienda || "").slice(0, 60),
      fecha: String(data.fecha || "").slice(0, 20),
      total: Math.max(0, num(data.total)),
      items,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: "Error leyendo la boleta" });
  }
};
