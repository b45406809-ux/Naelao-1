import { describe, expect, it } from "vitest";
import { classifyPython, pythonImports, shouldEscalate, TierMemory } from "./python-router.js";

describe("classifyPython", () => {
  it("keeps pure stdlib scripts in the isolate", () => {
    expect(classifyPython("import json, re\nfrom collections import Counter\nprint(json.dumps(1))", []).tier).toBe("isolate");
    expect(classifyPython("import os.path as p, sys\nprint(p.join('a','b'))", ["x.py"]).tier).toBe("isolate");
    expect(classifyPython("print(1)", ["-m", "json.tool"]).tier).toBe("isolate");
  });
  it.each([
    "import numpy as np", "import pandas", "from PIL import Image", "import requests, json", "import bs4", "from sklearn.model_selection import x",
    "try: import torch\nexcept ImportError: pass", "x = __import__('scipy')", "import matplotlib.pyplot as plt", "import lxml",
  ])("sends non-stdlib import to the container: %s", (source) => {
    const decision = classifyPython(source, []);
    expect(decision.tier).toBe("container");
    expect(decision.reason).toMatch(/non-stdlib/);
  });
  it.each([
    "import subprocess", "from multiprocessing import Pool", "import socket", "import ctypes", "import os\nos.system('ls')",
    "import os\nos.popen('ls')", "from os import fork", "import os\nos.execvp('a', [])", "import urllib.request", "import pip",
    "import threading\nThread(a)\nThread(b)\nThread(c)",
    "from concurrent.futures import ThreadPoolExecutor", "import ssl",
    "from urllib import request\nrequest.urlopen('https://example.com')", "from http import client\nclient.HTTPSConnection('example.com')",
  ])("sends process, network or native use to the container: %s", (source) => {
    expect(classifyPython(source, []).tier).toBe("container");
  });
  it.each([
    "__import__('os').system('id')", "import os as operating_system\noperating_system.system('id')",
    "exec(__import__('base64').b64decode('cHJpbnQoMSk='))", "eval('1 + 1')", "compile('x = 1', '<dynamic>', 'exec')",
  ])("routes dynamically selected code or process execution to the container: %s", (source) => {
    expect(classifyPython(source, []).tier).toBe("container");
  });
  it("judges -m modules and size", () => {
    expect(classifyPython("", ["-m", "pytest"]).tier).toBe("container");
    expect(classifyPython("", ["-m", "pip", "install", "x"]).tier).toBe("container");
    expect(classifyPython("x = 1\n" + "#".repeat(300 * 1024), []).reason).toMatch(/256 KB/);
  });
  it("lists top-level imports", () => {
    expect(pythonImports("import a.b as c, d\nfrom e.f import g\nfrom . import h\nimport_module('i.j')")).toEqual(["a.b", "d", "e.f.g", "i.j"]);
  });
});

describe("shouldEscalate", () => {
  it.each([
    "Traceback...\nModuleNotFoundError: No module named 'numpy'", "ImportError: cannot import name", "OSError: operation not supported",
    "isolate_memory_quota_unsupported", "code_cancelled_or_timed_out", "worker_loader_unavailable", "python_wasm_unavailable",
    "code_dependency_not_declared: use a pinned", "code_dynamic_import_forbidden", "Error: Cannot find module 'lodash'",
  ])("escalates %s", (stderr) => expect(shouldEscalate(stderr, 1)).toBe(true));
  it.each([
    "SyntaxError: invalid syntax", "ZeroDivisionError: division by zero", "NameError: name 'x' is not defined", "ValueError: nope", "",
  ])("does not escalate %j", (stderr) => expect(shouldEscalate(stderr, 1)).toBe(false));
  it("never escalates a successful run", () => expect(shouldEscalate("ModuleNotFoundError", 0)).toBe(false));
});

describe("TierMemory", () => {
  it("evicts least recently used entries", async () => {
    const memory = new TierMemory(2);
    const [a, b, c] = await Promise.all(["a", "b", "c"].map((s) => TierMemory.keyOf(s)));
    memory.set(a!, "container"); memory.set(b!, "isolate");
    memory.get(a!);
    memory.set(c!, "isolate");
    expect(memory.get(a!)).toBe("container");
    expect(memory.get(b!)).toBeUndefined();
    expect(memory.size).toBe(2);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});
