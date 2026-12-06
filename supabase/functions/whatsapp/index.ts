// Función de Supabase (Edge Function) que interpreta un mensaje de WhatsApp
// de un cliente de la carnicería y lo convierte en un pedido estructurado,
// usando la API de Anthropic (Claude) con "tool use" para forzar un
// resultado en JSON ordenado (igual que la función "whatsapp" del proyecto
// Agenda Taxi de Víctor).
//
// Requiere el secreto ANTHROPIC_API_KEY configurado en este proyecto de
// Supabase (Project Settings → Edge Functions → Secrets), con la misma
// llave que ya usa en su cuenta de Anthropic.

const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY");
const MODEL = "claude-haiku-5-5";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const TOOL = {
  name: "pedido_interpretado",
  description:
    "Pedido de carnicería extraído de un mensaje de WhatsApp escrito por un cliente.",
  input_schema: {
    type: "object",
    properties: {
      nombre_cliente: {
        type: ["string", "null"],
        description: "Nombre del cliente, solo si lo menciona en el mensaje.",
      },
      telefono: {
        type: ["string", "null"],
        description: "Teléfono/WhatsApp del cliente, solo si lo menciona.",
      },
      direccion: {
        type: ["string", "null"],
        description: "Dirección de entrega, solo si la menciona.",
      },
      sucursal: {
        type: ["string", "null"],
        description: "Sucursal que pidió (ej. Tepeyac o Ejidal), solo si la menciona.",
      },
      forma_pago: {
        type: ["string", "null"],
        description: "Forma de pago (efectivo, transferencia, tarjeta), solo si la menciona.",
      },
      productos: {
        type: "array",
        description:
          "Cada producto que el cliente pidió, usando el nombre MÁS PARECIDO del catálogo que se te dio.",
        items: {
          type: "object",
          properties: {
            producto_nombre: { type: "string" },
            cantidad_texto: {
              type: "string",
              description: "Cantidad tal como se entiende del mensaje, ej. '1/2 kg', '2 piezas', '1 kg'.",
            },
            notas: {
              type: ["string", "null"],
              description: "Indicación especial de ese producto si la hay (ej. 'sin hueso').",
            },
          },
          required: ["producto_nombre", "cantidad_texto"],
        },
      },
      resumen: {
        type: "string",
        description: "Resumen breve del pedido completo, en una línea.",
      },
      falta: {
        type: "array",
        description:
          "Lista de cosas que faltan o no quedaron claras en el mensaje (ej. 'no dijo su dirección', 'no se encontró un producto parecido a X').",
        items: { type: "string" },
      },
    },
    required: ["productos", "resumen", "falta"],
  },
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  try {
    if (!ANTHROPIC_API_KEY) {
      return new Response(
        JSON.stringify({ error: "Falta configurar el secreto ANTHROPIC_API_KEY en este proyecto de Supabase." }),
        { status: 500, headers: { ...CORS_HEADERS, "content-type": "application/json" } },
      );
    }

    const { texto, catalogo, paquetes, fecha_hora_campeche } = await req.json();

    if (!texto || !String(texto).trim()) {
      return new Response(JSON.stringify({ error: "Falta el texto del pedido." }), {
        status: 400,
        headers: { ...CORS_HEADERS, "content-type": "application/json" },
      });
    }

    const listaCatalogo = (catalogo || [])
      .map((p: { nombre: string; unidad?: string }) => `- ${p.nombre} (${p.unidad || "kg"})`)
      .join("\n");
    const listaPaquetes = (paquetes || []).map((p: { nombre: string }) => `- ${p.nombre}`).join("\n");

    const systemPrompt = `Eres un asistente que convierte mensajes de WhatsApp de clientes de una carnicería en pedidos estructurados.
Fecha y hora actual en Campeche, México: ${fecha_hora_campeche || "no especificada"}.

Catálogo real de productos disponibles:
${listaCatalogo || "(sin catálogo)"}

Paquetes/combos disponibles:
${listaPaquetes || "(ninguno)"}

Reglas muy importantes:
- NUNCA inventes datos que no estén en el mensaje del cliente. Si algo no se menciona, déjalo en null (o fuera de la lista) y anótalo en "falta".
- Para cada producto que el cliente pida, usa el nombre MÁS PARECIDO del catálogo de arriba. Si no se parece a nada del catálogo, usa el nombre tal como lo escribió el cliente y anótalo en "falta" para que lo revisen.
- No calcules precios ni totales, solo interpreta qué pidió.
- Si el cliente pide varias cosas en líneas o frases separadas, inclúyelas todas como productos distintos.`;

    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 1024,
        system: systemPrompt,
        messages: [{ role: "user", content: String(texto) }],
        tools: [TOOL],
        tool_choice: { type: "tool", name: TOOL.name },
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      return new Response(JSON.stringify({ error: "Error de la IA: " + errText }), {
        status: 502,
        headers: { ...CORS_HEADERS, "content-type": "application/json" },
      });
    }

    const data = await resp.json();
    const toolUse = (data.content || []).find((c: { type: string }) => c.type === "tool_use");
    if (!toolUse) {
      return new Response(JSON.stringify({ error: "La IA no devolvió un resultado interpretable." }), {
        status: 502,
        headers: { ...CORS_HEADERS, "content-type": "application/json" },
      });
    }

    return new Response(JSON.stringify(toolUse.input), {
      headers: { ...CORS_HEADERS, "content-type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), {
      status: 500,
      headers: { ...CORS_HEADERS, "content-type": "application/json" },
    });
  }
});
