import assert from "node:assert/strict";
import test from "node:test";

import {
  computeRequestStats,
  parseInteractionCondition,
  parseStartupCondition,
} from "./browser-metrics.mjs";

test("computeRequestStats 按 URL 去重并保留重复请求、分类与字节", () => {
  const records = [
    {
      url: "http://127.0.0.1/",
      resourceType: "document",
      status: 200,
      sizes: {
        responseBodySize: 500,
        responseHeadersSize: 100,
        requestBodySize: 0,
        requestHeadersSize: 50,
      },
    },
    {
      url: "http://127.0.0.1/assets/app.js",
      resourceType: "script",
      status: 200,
      sizes: {
        responseBodySize: 1000,
        responseHeadersSize: 100,
        requestBodySize: 0,
        requestHeadersSize: 40,
      },
    },
    {
      url: "http://127.0.0.1/assets/app.js",
      resourceType: "script",
      status: 200,
      sizes: {
        responseBodySize: 0,
        responseHeadersSize: 0,
        requestBodySize: 0,
        requestHeadersSize: 0,
      },
    },
    {
      url: "http://127.0.0.1/assets/font.woff2",
      resourceType: "font",
      status: 200,
      sizes: null,
    },
  ];
  const resourceEntries = [
    {
      name: "http://127.0.0.1/assets/app.js",
      initiatorType: "script",
      transferSize: 400,
      encodedBodySize: 300,
      decodedBodySize: 1000,
    },
    {
      name: "http://127.0.0.1/assets/app.js",
      initiatorType: "script",
      transferSize: 0,
      encodedBodySize: 0,
      decodedBodySize: 0,
    },
    {
      name: "http://127.0.0.1/assets/font.woff2",
      initiatorType: "css",
      transferSize: 200,
      encodedBodySize: 150,
      decodedBodySize: 180,
    },
  ];
  const stats = computeRequestStats(records, resourceEntries);
  assert.equal(stats.totalRequests, 4);
  assert.equal(stats.uniqueRequests, 3);
  assert.equal(stats.duplicateRequests, 1);
  assert.equal(stats.duplicateUrls[0].url, "http://127.0.0.1/assets/app.js");
  assert.equal(stats.duplicateUrls[0].count, 2);
  assert.deepEqual(stats.byResourceType.script, {
    totalRequests: 2,
    uniqueUrls: 1,
    responseBodyBytes: 1000,
  });
  assert.equal(stats.network.responseBodyBytes, 1500);
  assert.equal(stats.resourceTiming.rawEntries, 3);
  assert.equal(stats.resourceTiming.uniqueEntries, 2);
  assert.equal(stats.resourceTiming.transferBytes, 600);
  assert.equal(stats.resourceTiming.decodedBodyBytes, 1180);
  assert.equal(stats.resourceTiming.byInitiatorType.script.entries, 1);
  assert.deepEqual(stats.uniqueUrls, [
    "http://127.0.0.1/",
    "http://127.0.0.1/assets/app.js",
    "http://127.0.0.1/assets/font.woff2",
  ]);
});

test("启动与交互条件解析并拒绝未知条件", () => {
  assert.deepEqual(parseStartupCondition("cold", 150), { name: "cold", warm: false, latencyMs: 0 });
  assert.deepEqual(parseStartupCondition("warm", 150), { name: "warm", warm: true, latencyMs: 0 });
  assert.deepEqual(parseStartupCondition("cold-latency", 150), {
    name: "cold-latency",
    warm: false,
    latencyMs: 150,
  });
  assert.throws(() => parseStartupCondition("hot", 150), /未知启动条件/u);

  const options = { settleMs: 600, cpuThrottle: 4 };
  assert.equal(parseInteractionCondition("warm", options).kind, "settled");
  assert.deepEqual(parseInteractionCondition("cold", options).positions, ["start"]);
  assert.equal(parseInteractionCondition("cpu4x", options).cpuThrottleRate, 4);
  assert.throws(() => parseInteractionCondition("unknown", options), /未知交互条件/u);
});

test("computeRequestStats 将缓存响应返回的负数大小按 0 计，避免负字节", () => {
  const stats = computeRequestStats(
    [
      {
        url: "http://127.0.0.1/assets/app.js",
        resourceType: "script",
        status: 200,
        sizes: {
          responseBodySize: -5911,
          responseHeadersSize: -1,
          requestBodySize: -1,
          requestHeadersSize: 10,
        },
      },
    ],
    [],
  );
  assert.equal(stats.network.responseBodyBytes, 0);
  assert.equal(stats.network.responseHeadersBytes, 0);
  assert.equal(stats.network.requestBodyBytes, 0);
  assert.equal(stats.network.requestHeadersBytes, 10);
  assert.equal(stats.byResourceType.script.responseBodyBytes, 0);
});
