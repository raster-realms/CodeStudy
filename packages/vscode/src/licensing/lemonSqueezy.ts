/** Activating a licence key with Lemon Squeezy's licence API. No VS Code imports. */

export type Activation =
  | { ok: true; instanceId: string; product: string; customer?: string }
  | { ok: false; reason: string };

type Json = Record<string, any>;

/** Reads the API's answer. `productId`, when set, must match, so keys for other products are refused. */
export function interpretActivation(json: Json, productId?: number): Activation {
  const key = json.license_key as Json | undefined;
  const meta = (json.meta ?? {}) as Json;
  if (!json.activated) return { ok: false, reason: String(json.error || "The key couldn't be activated.") };
  if (key && !["active", "inactive"].includes(String(key.status))) {
    return { ok: false, reason: `The key is ${key.status}.` };
  }
  if (productId !== undefined && meta.product_id !== productId) {
    return { ok: false, reason: "This key is for a different product." };
  }
  const instanceId = json.instance?.id;
  if (typeof instanceId !== "string" || !instanceId) return { ok: false, reason: "The licence server sent an unexpected answer." };
  const product = [meta.product_name, meta.variant_name].filter((s) => typeof s === "string" && s && s !== "Default").join(" · ");
  return { ok: true, instanceId, product: product || "CodeStudy commercial licence", customer: meta.customer_name || undefined };
}

/**
 * Activates `key` for this installation. Only the key and `instanceName` (an anonymous install id) are sent.
 * Network problems come back as a reason, not an exception.
 */
export async function activateKey(apiBase: string, key: string, instanceName: string, productId?: number): Promise<Activation> {
  let res: Response;
  try {
    res = await fetch(`${apiBase}/v1/licenses/activate`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ license_key: key, instance_name: instanceName }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    return { ok: false, reason: `Couldn't reach the licence server (${(e as Error).message}). Check your connection and try again.` };
  }
  let json: Json;
  try {
    json = (await res.json()) as Json;
  } catch {
    return { ok: false, reason: `The licence server answered with HTTP ${res.status}.` };
  }
  return interpretActivation(json, productId);
}
