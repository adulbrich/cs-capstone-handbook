import assert from "node:assert/strict";
import { test } from "node:test";
import { laneCount, lanePool, MAX_LANES } from "./redact-lanes.mjs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("laneCount gives a lane for every `workers` cores, from 1 to MAX_LANES", () => {
  const two = [1, 2, 3, 4, 5, 6, 8, 16, undefined].map((cores) =>
    laneCount(cores, 2)
  );
  assert.deepEqual(two, [1, 1, 1, 2, 2, 3, 3, 3, 1]);
  assert.equal(MAX_LANES, 3);
});

test("lanePool runs no more reads than lanes, one read a lane, and serves waiting reads in order", {
  timeout: 2000,
}, async () => {
  const lanes = [{ name: "a" }, { name: "b" }];
  const { withLane } = lanePool(lanes);
  const busy = new Set();
  const order = [];
  let most = 0;
  const reads = [30, 5, 5, 5, 5].map((ms, call) =>
    withLane(async (lane) => {
      assert.ok(!busy.has(lane), "a lane reads one thing at a time");
      busy.add(lane);
      most = Math.max(most, busy.size);
      order.push(call);
      await wait(ms);
      busy.delete(lane);
      return `${call} in ${lane.name}`;
    })
  );
  const results = await Promise.all(reads);
  assert.equal(most, 2);
  assert.deepEqual(order, [0, 1, 2, 3, 4]);
  assert.deepEqual(
    results.map((r) => r.split(" ")[0]),
    ["0", "1", "2", "3", "4"]
  );
});

test("lanePool gives a lane back when its read throws, and rejects as the read did", {
  timeout: 2000,
}, async () => {
  const { withLane } = lanePool(["only"]);
  const failed = withLane(async () => {
    await wait(5);
    throw new Error("OCR failed");
  });
  const after = withLane((lane) => `read in ${lane}`);
  await assert.rejects(failed, /OCR failed/u);
  assert.equal(await after, "read in only");
});
