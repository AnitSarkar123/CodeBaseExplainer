import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

// Outbound targets the server is asked to reach on a user's behalf (a BYOK
// model endpoint, a bring-your-own database) must be public internet hosts.
// Without this a signed-in user could aim the server at loopback, private
// ranges or a cloud metadata address and read what it answers through errors.

function isPrivateAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  if (isIP(ip) === 6) {
    return (
      ip === "::" ||
      ip === "::1" ||
      ip.startsWith("fe80") ||
      ip.startsWith("fc") ||
      ip.startsWith("fd") ||
      ip.startsWith("::ffff:127.") ||
      ip.startsWith("::ffff:10.") ||
      ip.startsWith("::ffff:192.168.") ||
      ip.startsWith("::ffff:169.254.")
    );
  }
  return false;
}

/** Returns an error sentence when the host is not a public internet address. */
export async function checkPublicHost(hostname: string): Promise<string | null> {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "" || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return "must be a public host";
  }
  if (isIP(host) !== 0) return isPrivateAddress(host) ? "must be a public address" : null;
  try {
    const records = await lookup(host, { all: true, verbatim: true });
    if (records.length === 0) return "did not resolve";
    if (records.some((record) => isPrivateAddress(record.address))) return "resolves to a private address";
    return null;
  } catch {
    return "did not resolve";
  }
}
