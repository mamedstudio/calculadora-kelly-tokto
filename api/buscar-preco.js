import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({});

const cache = new Map();
const CACHE_TTL_MS = 1000 * 60 * 60 * 6;

function extrairJson(texto) {
  if (!texto) return null;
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
    return res.status(405).json({ error: "Método não permitido. Use POST." });
  }

  try {
    const { produto } = req.body || {};
    const termo = String(produto || "").trim();

    if (!termo || termo.length < 3) {
      return res.status(400).json({ error: "Informe o nome ou modelo do produto." });
    }

    const chaveCache = termo.toLowerCase();
    const itemCache = cache.get(chaveCache);
    if (itemCache && Date.now() - itemCache.timestamp < CACHE_TTL_MS) {
      return res.status(200).json({ ...itemCache.data, cached: true });
    }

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
      model: "gemini-2.5-flash",
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });

    const dados = extrairJson(response.text);

    const chunks =
      response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const fontes = chunks
      .map((c) => c.web && { titulo: c.web.title, url: c.web.uri })
      .filter(Boolean)
      .slice(0, 3);

    if (!dados || typeof dados.preco_marketplace !== "number") {
      return res.status(200).json({
        ok: false,
        termo,
        raw: response.text || "",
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
    console.error("Erro em /api/buscar-preco:", err);
    return res.status(500).json({
      ok: false,
      error: "Falha ao consultar preço na internet.",
    });
  }
}
