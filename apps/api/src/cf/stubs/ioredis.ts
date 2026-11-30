/** Redis fan-out is stubbed: the spike runs a single instance with the
 * in-memory broadcast adapter. Constructing a client fails loudly. */
class Redis {
  constructor() {
    throw new Error("ioredis is not available on the Workers spike");
  }
  static Cluster = class {
    constructor() {
      throw new Error("ioredis is not available on the Workers spike");
    }
  };
}
export default Redis;
export const Cluster = Redis.Cluster;
