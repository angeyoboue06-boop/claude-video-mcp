import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

type Bindings = { HF_TOKEN?: string; MCP_KEY?: string };

const SPACE = "https://lightricks-ltx-2-3.hf.space";
const SIZES = {
	"16:9": [768, 512],
	"9:16": [512, 768],
	"1:1": [768, 768],
} as const;

function findUrl(x: any): string | null {
	if (x && typeof x === "object") {
		if (typeof x.url === "string") return x.url;
		for (const v of Object.values(x)) {
			const u = findUrl(v);
			if (u) return u;
		}
	}
	return null;
}

function createServer(env: Bindings) {
	const server = new McpServer({
		name: "Claude Video Engine",
		version: "1.0.0",
	});

	server.registerTool(
		"generate_video",
		{
			description:
				"Génère une courte vidéo (1 à 6 s) avec LTX-2.3 à partir d'un texte, avec une image de départ facultative. Peut durer 1 à 2 minutes.",
			inputSchema: z.object({
				prompt: z.string(),
				duration: z.number().min(1).max(6).default(3),
				aspect: z.enum(["16:9", "9:16", "1:1"]).default("16:9"),
				image_url: z.string().url().optional(),
			}),
		},
		async ({ prompt, duration, aspect, image_url }) => {
			const text = (t: string) => ({
				content: [{ type: "text" as const, text: t }],
			});
			if (!env.HF_TOKEN) return text("Erreur : le secret HF_TOKEN est absent.");

			const [width, height] = SIZES[aspect ?? "16:9"];
			const image = image_url
				? { path: image_url, url: image_url, meta: { _type: "gradio.FileData" } }
				: null;
			const auth = { Authorization: `Bearer ${env.HF_TOKEN}` };

			try {
				const start = await fetch(`${SPACE}/gradio_api/call/generate_video`, {
					method: "POST",
					headers: { "Content-Type": "application/json", ...auth },
					body: JSON.stringify({
						data: [image, prompt, duration ?? 3, false, 42, true, height, width],
					}),
				});
				if (!start.ok) {
					return text(
						`Erreur au démarrage (${start.status}) : ${(await start.text()).slice(0, 300)}`,
					);
				}
				const { event_id } = (await start.json()) as { event_id?: string };
				if (!event_id) return text("Erreur : pas d'identifiant de génération.");

				const res = await fetch(
					`${SPACE}/gradio_api/call/generate_video/${event_id}`,
					{ headers: auth, signal: AbortSignal.timeout(170000) },
				);
				const body = await res.text();

				let event = "";
				let result: unknown = null;
				let errorMsg = "";
				for (const line of body.split("\n")) {
					if (line.startsWith("event:")) event = line.slice(6).trim();
					else if (line.startsWith("data:")) {
						const data = line.slice(5).trim();
						if (event === "complete") {
							try {
								result = JSON.parse(data);
							} catch {}
						} else if (event === "error") errorMsg = data;
					}
				}

				const url = findUrl(result);
				if (url) {
					return text(
						`Vidéo prête (lien temporaire, ouvre-le ou télécharge-le vite) : ${url}`,
					);
				}
				return text(
					`Aucune vidéo reçue (quota GPU, Space indisponible ou délai dépassé). ${errorMsg}`,
				);
			} catch (e) {
				return text(`Erreur : ${String(e)}`);
			}
		},
	);

	return server;
}

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext) {
		const b = env as unknown as Bindings;
		if (b.MCP_KEY && request.headers.get("Authorization") !== `Bearer ${b.MCP_KEY}`) {
			return new Response("Unauthorized", { status: 401 });
		}
		return createMcpHandler(() => createServer(b))(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
