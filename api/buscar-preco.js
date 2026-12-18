import { GoogleGenAI } from "@google/genai";

const cache = new Map();
const CACHE_TTL_MS = 1000 * 60 * 60 * 6;

function extrairJson(texto) {
  if (!texto || typeof texto !== "string") return null;
  const limpo = texto.replace(/```json|```/gi, "").trim();
  const match = limpo.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Método não permitido. Use POST." });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      ok: false,
      error: "Variável GEMINI_API_KEY não encontrada no ambiente da Vercel.",
    });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const termo = String(body.produto || "").trim();

    if (!termo || termo.length < 3) {
      return res.status(400).json({ ok: false, error: "Informe o nome ou modelo do produto." });
    }

    const chaveCache = termo.toLowerCase();
    const itemCache = cache.get(chaveCache);
    if (itemCache && Date.now() - itemCache.timestamp < CACHE_TTL_MS) {
      return res.status(200).json({ ...itemCache.data, cached: true });
    }

    const ai = new GoogleGenAI({ apiKey });

    const prompt = `
Pesquise o preço atual em reais (BRL) no Brasil para o produto: "${termo}" em marketplaces (como Mercado Livre, Shopee, Amazon ou similares).
Considere o preço à vista/padrão do produto unitário (evite kits de várias unidades ou itens usados, a menos que o termo peça isso).

Responda APENAS com um objeto JSON válido neste formato exato:
{
  "produto_encontrado": "nome resumido do produto encontrado",
  "preco_marketplace": 89.90,
  "marketplace": "nome da loja/marketplace",
  "observacao": "ex.: preço à vista / sem frete ou com frete informado"
}
Se não encontrar um preço confiável em BRL, use "preco_marketplace": null.
`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });

    const textoResposta =
      typeof response?.text === "string"
        ? response.text
        : response?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";

    const dados = extrairJson(textoResposta);

    const chunks = response?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const fontes = chunks
      .map((c) => c?.web && { titulo: c.web.title, url: c.web.uri })
      .filter(Boolean)
      .slice(0, 3);

    if (!dados || typeof dados.preco_marketplace !== "number" || Number.isNaN(dados.preco_marketplace)) {
      return res.status(200).json({
        ok: false,
        termo,
        fontes,
        mensagem: "Não foi possível extrair um preço numérico confiável.",
      });
    }

    const payload = {
      ok: true,
      termo,
      produtoEncontrado: dados.produto_encontrado || termo,
      precoMarketplace: Number(dados.preco_marketplace.toFixed(2)),
      marketplace: dados.marketplace || "Marketplace",
      observacao: dados.observacao || "",
      fontes,
      cached: false,
    };

    cache.set(chaveCache, { timestamp: Date.now(), data: payload });
    return res.status(200).json(payload);
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Falha ao consultar preço na internet.",
    });
  }
}
