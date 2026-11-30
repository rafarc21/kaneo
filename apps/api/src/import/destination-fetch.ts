import type { FetchLike } from "@kaneo/importers";
import { Agent, fetch, type RequestInit as UndiciRequestInit } from "undici";
import { createDestinationLookup } from "./destination-lookup";

// Built on first use rather than at module scope: this module is in the
// Workers boot graph, and the spike's undici stub throws from the Agent
// constructor (it cannot honour the SSRF/DNS-pinning connect.lookup). Lazy
// construction keeps the worker bootable and still fails loudly the moment a
// guarded outbound request is actually attempted.
let agent: Agent | undefined;

export const destinationFetch: FetchLike = async (input, init) => {
  agent ??= new Agent({ connect: { lookup: createDestinationLookup() } });
  const response = await fetch(input, {
    ...(init as UndiciRequestInit),
    dispatcher: agent,
  });
  return response as unknown as Response;
};
