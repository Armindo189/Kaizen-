/**
 * Cloudflare Worker para o DERIV PRO BOT AI
 * Modelo: @cf/openai/gpt-oss-120b
 * 
 * Como configurar na Cloudflare:
 * 1. Acesse o Cloudflare Dashboard -> Workers & Pages -> Create Application -> Create Worker.
 * 2. Cole este código no editor do Worker.
 * 3. Em Settings -> Variables and Secrets, adicione:
 *    - CF_ACCOUNT_ID: ID da sua conta Cloudflare
 *    - CF_API_TOKEN: Token de API da Cloudflare com permissão "Workers AI: Read/Edit"
 * 4. Salve e implante ("Deploy").
 * 5. Seu endpoint será: https://deriv-pro-bot-ai.<seu-subdominio>.workers.dev
 */

export default {
  async fetch(request, env) {
    // Tratamento de requisições de preflight CORS (OPTIONS)
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
          "Access-Control-Max-Age": "86400"
        }
      });
    }

    if (request.method !== "POST") {
      return new Response(JSON.stringify({ 
        error: "Método não permitido. Utilize POST com payload JSON." 
      }), {
        status: 405,
        headers: { 
          "Content-Type": "application/json", 
          "Access-Control-Allow-Origin": "*" 
        }
      });
    }

    try {
      const body = await request.json();
      const accountId = env.CF_ACCOUNT_ID;
      const apiToken = env.CF_API_TOKEN;

      if (!accountId || !apiToken) {
        return new Response(JSON.stringify({
          error: "Cloudflare Worker não configurado: adicione CF_ACCOUNT_ID e CF_API_TOKEN nos Secrets do Worker no Cloudflare Dashboard."
        }), {
          status: 500,
          headers: { 
            "Content-Type": "application/json", 
            "Access-Control-Allow-Origin": "*" 
          }
        });
      }

      const cfEndpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`;

      // Modelo padrão estrito conforme especificação: @cf/openai/gpt-oss-120b
      const payload = {
        model: body.model || "@cf/openai/gpt-oss-120b",
        messages: body.messages || [],
        max_tokens: Math.min(body.max_tokens || 1024, 2048),
        temperature: body.temperature ?? 0.3,
        ...(body.response_format ? { response_format: body.response_format } : {}),
        ...(body.tools ? { tools: body.tools } : {}),
        ...(body.tool_choice ? { tool_choice: body.tool_choice } : {})
      };

      const cfResponse = await fetch(cfEndpoint, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
      });

      const data = await cfResponse.json();

      return new Response(JSON.stringify(data), {
        status: cfResponse.status,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*"
        }
      });

    } catch (err) {
      return new Response(JSON.stringify({ 
        error: "Erro no Worker: " + (err.message || String(err)) 
      }), {
        status: 500,
        headers: { 
          "Content-Type": "application/json", 
          "Access-Control-Allow-Origin": "*" 
        }
      });
    }
  }
};
