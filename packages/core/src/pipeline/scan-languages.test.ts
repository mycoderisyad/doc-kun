import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PARSED_LANGUAGES } from '../ingestion/policy.js';
import { STRUCTURAL_LANGUAGE_IDS } from '../analysis/lang/index.js';
import { executeScan, planScan, type ScanOutcome } from './scan.js';
import { openWorkspace, type Workspace } from './workspace.js';

/** A small polyglot repository. Every file is real source for its language. */
const FILES: Record<string, string> = {
  'Cargo.toml': '[workspace]\nmembers = ["crates/core", "crates/app"]\n',
  'crates/core/Cargo.toml': '[package]\nname = "demo-core"\nversion = "0.1.0"\n\n[dependencies]\nserde = "1"\n',
  'crates/core/src/lib.rs': `//! Core crate.
pub mod store;
mod util;
pub use store::Store;
use serde::Serialize;

/// Adds one to the input value.
#[inline]
pub fn add_one(value: i32) -> i32 {
    fn local_helper() {}
    local_helper();
    util::clamp(value + 1)
}

pub(crate) struct Hidden;

/// Says "hi" to the caller.
pub fn quoted() {}

#[cfg(test)]
mod tests {
    use super::*;
    use super::add_one as plus_one;

    #[test]
    fn adds() {
        assert_eq!(add_one(1), 2);
    }

    #[test]
    fn adds_through_a_renamed_import() {
        assert_eq!(plus_one(1), 2);
    }
}
`,
  'crates/core/src/store.rs': `use crate::util::clamp;

/// Keeps counters in memory and
/// clamps them on every bump.
///
/// Not part of the opening sentence.
pub struct Store {
    count: i32,
}

impl Store {
    /// Creates an empty store.
    pub fn open() -> Self {
        Store { count: 0 }
    }

    pub fn bump(&mut self) -> i32 {
        self.count = clamp(self.count + 1);
        self.count
    }
}

pub trait Flush {
    fn flush(&self);
}

impl Flush for Store {
    fn flush(&self) {}
}
`,
  'crates/core/src/util.rs': 'pub fn clamp(value: i32) -> i32 {\n    value.min(100)\n}\n',
  'crates/app/Cargo.toml': '[package]\nname = "demo-app"\nversion = "0.1.0"\n\n[dependencies]\ndemo-core = { path = "../core" }\n',
  'crates/app/src/main.rs': `use demo_core::{add_one, Store};

fn main() {
    let mut store = Store::open();
    store.bump();
    println!("{}", add_one(1));
}
`,
  'py/app/__init__.py': 'VERSION = "1.0"\n',
  'py/app/service.py': `from .helpers import normalize
import os


def greet(name):
    """Return a greeting for the given name."""
    return "hello " + normalize(name)


class Greeter:
    """Greets people politely."""

    def run(self, name):
        return greet(name)

    def _private(self):
        pass
`,
  'py/app/helpers.py': 'def normalize(value):\n    return value.strip()\n',
  'py/tests/test_service.py': 'from app.service import greet\n\n\ndef test_greet():\n    assert greet("a") == "hello a"\n',
  'py/broken.py': 'def ok():\n    return 1\n\ndef (:\n  ]]]\n',
  'go/calc/calc.go': `package calc

import "fmt"

// Add returns the sum of two integers.
func Add(a int, b int) int {
	return helper(a) + b
}

func helper(a int) int { return a }

type Server struct {
	Port int
}

// Run starts the server loop.
func (s *Server) Run() {
	fmt.Println(Add(1, 2))
}

type Runner interface {
	Run()
}

const MaxItems = 10
`,
  'go/calc/calc_test.go': 'package calc\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {\n\tif Add(1, 2) != 3 {\n\t\tt.Fatal("bad")\n\t}\n}\n',
  'java/src/main/java/com/demo/Greeter.java': `package com.demo;

import com.demo.util.Text;
import java.util.List;

/** Builds greeting messages. */
public class Greeter {
    public String greet(String name) {
        return prefix() + Text.trim(name);
    }

    private String prefix() {
        return "hi ";
    }
}
`,
  'java/src/main/java/com/demo/util/Text.java': 'package com.demo.util;\n\npublic class Text {\n    public static String trim(String s) {\n        return s.trim();\n    }\n}\n',
  'java/src/test/java/com/demo/GreeterTest.java': 'package com.demo;\n\nimport org.junit.jupiter.api.Test;\n\nclass GreeterTest {\n    @Test\n    void greets() {\n        check();\n    }\n\n    private void check() {}\n}\n',
  'cs/Calc.cs': `using System;

namespace Demo.Math
{
    /// <summary>
    /// Adds numbers for the demo.
    /// </summary>
    public class Calc
    {
        public int Total { get; set; }

        public int Add(int a, int b)
        {
            return Clamp(a + b);
        }

        private int Clamp(int v) { return v; }
    }

    public interface IShape { double Area(); }
}
`,
  'c/include/util.h': '#ifndef UTIL_H\n#define UTIL_H\n/* Clamp a value to the allowed range. */\nint clamp(int value);\n#endif\n',
  'c/src/main.c': `#include "../include/util.h"
#include <stdio.h>

#define LIMIT 10

struct Point { int x; int y; };

static int twice(int v) { return v * 2; }

int clamp(int value) { return value > LIMIT ? LIMIT : value; }

int main(void) {
    printf("%d", clamp(twice(3)));
    return 0;
}
`,
  'cpp/shape.hpp': '#pragma once\nnamespace geo {\n/// A rectangle with integer sides.\nclass Rect {\n public:\n  int area() const;\n  int width;\n};\n}\n',
  'cpp/shape.cpp': '#include "shape.hpp"\nnamespace geo {\nint scale(int v) { return v; }\nint Rect::area() const { return scale(width); }\n}\n',
  'php/src/Greeter.php': `<?php
namespace App;

use App\\Util\\Text;

/** Builds greetings. */
class Greeter
{
    public function greet(string $name): string
    {
        return shout($name);
    }

    private function secret(): void {}
}

function shout(string $s): string
{
    return strtoupper($s);
}
`,
  'php/src/Util/Text.php': '<?php\nnamespace App\\Util;\n\nclass Text {}\n',
  'rb/lib/greeter.rb': `require_relative 'text_util'
require 'json'

module Demo
  class Greeter
    def greet(name)
      decorate(name)
    end

    def decorate(name)
      squish(name)
    end
  end
end
`,
  'rb/lib/text_util.rb': '# Removes repeated spaces.\ndef squish(s)\n  s\nend\n',
  'swift/Sources/Shape.swift': `import Foundation

/// A rectangle with a width and a height.
public struct Rect {
    var width: Int

    public func area() -> Int {
        return scale(width)
    }

    func scale(_ v: Int) -> Int { return v }
}

protocol Drawable {
    func draw()
}

extension Rect {
    func describe() -> String { return "rect" }
}
`,
  'dart/lib/counter.dart': `import 'src/util.dart';
import 'package:flutter/material.dart';

/// Counts things for the demo.
class Counter {
  int value = 0;

  void increment() {
    value++;
  }
}

int twice(int x) => x * 2;
`,
  'dart/lib/src/util.dart': 'String trim(String s) => s.trim();\n',
  'scripts/build.sh': '#!/bin/bash\nsource ./lib.sh\n\n# Build everything in release mode.\nbuild_all() {\n  log "building"\n}\n\nbuild_all\n',
  'scripts/lib.sh': 'log() {\n  echo "$1"\n}\n',
  'ui/app.slint': `import { Button } from "std-widgets.slint";
import { Card } from "widgets/card.slint";

// The main window of the demo.
export component AppWindow inherits Window {
    in property <string> title: "Demo";
    property <int> hidden-count;
    callback save-clicked(string);
    public function reset() { }
    // Card { } in a comment is not an element
    Card {
        heading: root.title;
    }
}
`,
  'ui/widgets/card.slint': 'export component Card inherits Rectangle {\n    in property <string> heading;\n    Text { text: root.heading; }\n}\n',
  'kt/Main.kt': 'fun main() {\n    println("hi")\n}\n',
};

let tmp: string;
let ws: Workspace;
let scan: ScanOutcome;
let keys: Set<string>;
let observed: string[];

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'doc-kun-lang-'));
  const repo = join(tmp, 'repo');
  for (const [path, content] of Object.entries(FILES)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  ws = openWorkspace(repo);
  scan = await executeScan(ws, await planScan(ws, { kind: 'local', path: repo }));
  keys = new Set(ws.store.listNodes(scan.snapshot.id).map((n) => n.stableKey));
  observed = ws.store.listClaims(scan.snapshot.id, 'observed').map((c) => c.statement);
}, 120_000);

afterAll(() => {
  ws?.close();
  rmSync(tmp, { recursive: true, force: true });
});

const symbol = (path: string, name: string) => scan.index.symbols.find((s) => s.path === path && s.stableKey === `symbol:${path}#${name}`);

function hasEdge(relation: string, from: string, to: string): boolean {
  const nodes = new Map(scan.index.nodes.map((n) => [n.id, n.stableKey]));
  return scan.index.edges.some((e) => e.relation === relation && nodes.get(e.from) === from && nodes.get(e.to) === to);
}

describe('scan of a polyglot repository', () => {
  it('verifies every deterministic claim against its cited evidence', () => {
    expect(scan.rejected.map((r) => `${r.claim.statement} :: ${r.verifications.find((v) => v.result === 'fail')?.detail ?? ''}`)).toEqual([]);
    expect(scan.claims.observed).toBeGreaterThan(80);
  });

  it('declares every structurally indexed language as parsed', () => {
    for (const id of STRUCTURAL_LANGUAGE_IDS) expect(PARSED_LANGUAGES.has(id), id).toBe(true);
    expect(scan.coverage.parserLanguages).toEqual(expect.arrayContaining(['rust', 'python', 'go', 'java', 'csharp', 'c', 'cpp', 'php', 'ruby', 'swift', 'dart', 'shell', 'slint']));
  });

  describe('Rust', () => {
    it('indexes items with visibility, signatures and doc comments', () => {
      const add = symbol('crates/core/src/lib.rs', 'add_one');
      expect(add).toMatchObject({ kind: 'function', exported: true, signature: 'pub fn add_one(value: i32) -> i32', docComment: 'Adds one to the input value.' });
      expect(symbol('crates/core/src/lib.rs', 'Hidden')).toMatchObject({ kind: 'struct', exported: false });
      expect(symbol('crates/core/src/store.rs', 'Store')).toMatchObject({ kind: 'struct', exported: true, signature: 'pub struct Store' });
      expect(symbol('crates/core/src/store.rs', 'Store::open')).toMatchObject({ kind: 'method', exported: true });
      expect(symbol('crates/core/src/store.rs', 'Flush')).toMatchObject({ kind: 'trait' });
      expect(symbol('crates/core/src/store.rs', 'Flush::flush')).toMatchObject({ kind: 'method', exported: true });
      expect(symbol('crates/core/src/store.rs', 'Store::flush')).toMatchObject({ kind: 'method', exported: false });
      expect(observed).toContain('`crates/core/src/lib.rs` exports function `pub fn add_one(value: i32) -> i32`.');
      expect(observed).toContain('The doc comment of `Store` in `crates/core/src/store.rs` states: "Keeps counters in memory and clamps them on every bump."');
    });

    it('leaves out items local to a function body and doc text it cannot quote verbatim', () => {
      expect(scan.index.symbols.some((s) => s.name === 'local_helper')).toBe(false);
      expect(symbol('crates/core/src/lib.rs', 'quoted')?.docComment).toBeNull();
    });

    it('resolves path calls through the module tree, use declarations and re-exports', () => {
      expect(hasEdge('calls', 'symbol:crates/core/src/lib.rs#add_one', 'symbol:crates/core/src/util.rs#clamp')).toBe(true);
      expect(hasEdge('calls', 'symbol:crates/core/src/store.rs#Store::bump', 'symbol:crates/core/src/util.rs#clamp')).toBe(true);
      expect(hasEdge('calls', 'symbol:crates/app/src/main.rs#main', 'symbol:crates/core/src/store.rs#Store::open')).toBe(true);
      expect(hasEdge('calls', 'symbol:crates/app/src/main.rs#main', 'symbol:crates/core/src/lib.rs#add_one')).toBe(true);
      expect(observed).toContain('`main` (crates/app/src/main.rs) calls `open` (crates/core/src/store.rs).');
    });

    it('does not link a method call on a value', () => {
      expect(hasEdge('calls', 'symbol:crates/app/src/main.rs#main', 'symbol:crates/core/src/store.rs#Store::bump')).toBe(false);
    });

    it('links modules, imports across crates and declared dependencies', () => {
      expect(hasEdge('imports', 'module:crates/core/src/lib.rs', 'module:crates/core/src/util.rs')).toBe(true);
      expect(hasEdge('imports', 'module:crates/app/src/main.rs', 'module:crates/core/src/store.rs')).toBe(true);
      expect(hasEdge('depends_on', 'module:crates/core/src/lib.rs', 'package:serde')).toBe(true);
      expect(observed).toContain('`crates/core/src/store.rs` imports `clamp` from `crates/core/src/util.rs`.');
    });

    it('records #[test] functions as tests with the functions they call', () => {
      expect(keys.has('test:crates/core/src/lib.rs#tests::adds')).toBe(true);
      expect(hasEdge('tests', 'test:crates/core/src/lib.rs#tests::adds', 'symbol:crates/core/src/lib.rs#add_one')).toBe(true);
      expect(observed).toContain('In `crates/core/src/lib.rs`, the test `adds` calls `add_one`.');
      // The call site says `plus_one`; the declaration it resolves to is cited, so the name is grounded.
      expect(observed).toContain('In `crates/core/src/lib.rs`, the test `adds_through_a_renamed_import` calls `add_one`.');
    });
  });

  it('indexes Python functions, classes, docstrings, imports and tests', () => {
    expect(symbol('py/app/service.py', 'greet')).toMatchObject({ kind: 'function', exported: true, signature: 'def greet(name)', docComment: 'Return a greeting for the given name.' });
    expect(symbol('py/app/service.py', 'Greeter.run')).toMatchObject({ kind: 'method', exported: true });
    expect(symbol('py/app/service.py', 'Greeter._private')).toMatchObject({ exported: false });
    expect(symbol('py/app/__init__.py', 'VERSION')).toMatchObject({ kind: 'variable' });
    expect(hasEdge('imports', 'module:py/app/service.py', 'module:py/app/helpers.py')).toBe(true);
    expect(hasEdge('calls', 'symbol:py/app/service.py#Greeter.run', 'symbol:py/app/service.py#greet')).toBe(true);
    expect(hasEdge('calls', 'symbol:py/app/service.py#greet', 'symbol:py/app/helpers.py#normalize')).toBe(true);
    expect(hasEdge('tests', 'test:py/tests/test_service.py#test_greet', 'symbol:py/app/service.py#greet')).toBe(true);
  });

  it('keeps going when a file has syntax errors and says so', () => {
    expect(symbol('py/broken.py', 'ok')).toBeDefined();
    expect(scan.coverage.limitations.some((l) => /Python file\(s\) contain syntax the parser could not fully read/.test(l))).toBe(true);
  });

  it('indexes Go functions, methods with receivers, types and package-level calls', () => {
    expect(symbol('go/calc/calc.go', 'Add')).toMatchObject({ kind: 'function', exported: true, signature: 'func Add(a int, b int) int', docComment: 'Add returns the sum of two integers.' });
    expect(symbol('go/calc/calc.go', 'helper')).toMatchObject({ exported: false });
    expect(symbol('go/calc/calc.go', 'Server')).toMatchObject({ kind: 'struct' });
    expect(symbol('go/calc/calc.go', 'Runner')).toMatchObject({ kind: 'interface' });
    expect(symbol('go/calc/calc.go', 'Server.Run')).toMatchObject({ kind: 'method' });
    expect(symbol('go/calc/calc.go', 'MaxItems')).toMatchObject({ kind: 'const' });
    expect(hasEdge('calls', 'symbol:go/calc/calc.go#Add', 'symbol:go/calc/calc.go#helper')).toBe(true);
    expect(hasEdge('tests', 'test:go/calc/calc_test.go#TestAdd', 'symbol:go/calc/calc.go#Add')).toBe(true);
    expect(keys.has('package:fmt')).toBe(true);
  });

  it('indexes Java types, members, imports and annotated tests', () => {
    const path = 'java/src/main/java/com/demo/Greeter.java';
    expect(symbol(path, 'Greeter')).toMatchObject({ kind: 'class', exported: true, docComment: 'Builds greeting messages.' });
    expect(symbol(path, 'Greeter.greet')).toMatchObject({ kind: 'method', exported: true });
    expect(symbol(path, 'Greeter.prefix')).toMatchObject({ exported: false });
    expect(hasEdge('calls', `symbol:${path}#Greeter.greet`, `symbol:${path}#Greeter.prefix`)).toBe(true);
    expect(hasEdge('imports', `module:${path}`, 'module:java/src/main/java/com/demo/util/Text.java')).toBe(true);
    expect(keys.has('test:java/src/test/java/com/demo/GreeterTest.java#GreeterTest.greets')).toBe(true);
  });

  it('indexes C# types inside namespaces with XML doc comments', () => {
    expect(symbol('cs/Calc.cs', 'Demo.Math.Calc')).toMatchObject({ kind: 'class', exported: true, docComment: 'Adds numbers for the demo.' });
    expect(symbol('cs/Calc.cs', 'Demo.Math.Calc.Total')).toMatchObject({ kind: 'property' });
    expect(symbol('cs/Calc.cs', 'Demo.Math.IShape')).toMatchObject({ kind: 'interface' });
    expect(hasEdge('calls', 'symbol:cs/Calc.cs#Demo.Math.Calc.Add', 'symbol:cs/Calc.cs#Demo.Math.Calc.Clamp')).toBe(true);
  });

  it('indexes C functions, macros, structs and header prototypes', () => {
    expect(symbol('c/include/util.h', 'clamp')).toMatchObject({ kind: 'function', exported: true, docComment: 'Clamp a value to the allowed range.' });
    expect(symbol('c/src/main.c', 'twice')).toMatchObject({ kind: 'function', exported: false, signature: 'static int twice(int v)' });
    expect(symbol('c/src/main.c', 'Point')).toMatchObject({ kind: 'struct' });
    expect(symbol('c/src/main.c', 'LIMIT')).toMatchObject({ kind: 'macro' });
    expect(hasEdge('calls', 'symbol:c/src/main.c#main', 'symbol:c/src/main.c#twice')).toBe(true);
    expect(hasEdge('imports', 'module:c/src/main.c', 'module:c/include/util.h')).toBe(true);
  });

  it('indexes C++ classes, namespaces and out-of-line member functions', () => {
    expect(symbol('cpp/shape.hpp', 'geo::Rect')).toMatchObject({ kind: 'class', docComment: 'A rectangle with integer sides.' });
    expect(symbol('cpp/shape.hpp', 'geo::Rect::area')).toMatchObject({ kind: 'method' });
    expect(symbol('cpp/shape.cpp', 'geo::Rect::area')).toMatchObject({ kind: 'method' });
    expect(hasEdge('calls', 'symbol:cpp/shape.cpp#geo::Rect::area', 'symbol:cpp/shape.cpp#geo::scale')).toBe(true);
  });

  it('indexes PHP classes, methods, functions and namespace imports', () => {
    expect(symbol('php/src/Greeter.php', 'Greeter')).toMatchObject({ kind: 'class', docComment: 'Builds greetings.' });
    expect(symbol('php/src/Greeter.php', 'Greeter::secret')).toMatchObject({ kind: 'method', exported: false });
    expect(hasEdge('calls', 'symbol:php/src/Greeter.php#Greeter::greet', 'symbol:php/src/Greeter.php#shout')).toBe(true);
    expect(hasEdge('imports', 'module:php/src/Greeter.php', 'module:php/src/Util/Text.php')).toBe(true);
  });

  it('indexes Ruby modules, classes, methods and required files', () => {
    expect(symbol('rb/lib/greeter.rb', 'Demo::Greeter')).toMatchObject({ kind: 'class' });
    expect(hasEdge('calls', 'symbol:rb/lib/greeter.rb#Demo::Greeter::greet', 'symbol:rb/lib/greeter.rb#Demo::Greeter::decorate')).toBe(true);
    expect(hasEdge('calls', 'symbol:rb/lib/greeter.rb#Demo::Greeter::decorate', 'symbol:rb/lib/text_util.rb#squish')).toBe(true);
    expect(symbol('rb/lib/text_util.rb', 'squish')?.docComment).toBe('Removes repeated spaces.');
    expect(keys.has('package:json')).toBe(true);
  });

  it('indexes Swift types, protocols, extensions and member calls', () => {
    expect(symbol('swift/Sources/Shape.swift', 'Rect')).toMatchObject({ kind: 'struct', exported: true, docComment: 'A rectangle with a width and a height.' });
    expect(symbol('swift/Sources/Shape.swift', 'Drawable')).toMatchObject({ kind: 'interface', exported: false });
    expect(symbol('swift/Sources/Shape.swift', 'Rect.describe')).toMatchObject({ kind: 'method' });
    expect(hasEdge('calls', 'symbol:swift/Sources/Shape.swift#Rect.area', 'symbol:swift/Sources/Shape.swift#Rect.scale')).toBe(true);
  });

  it('indexes Dart classes, methods, functions and imports', () => {
    expect(symbol('dart/lib/counter.dart', 'Counter')).toMatchObject({ kind: 'class', docComment: 'Counts things for the demo.' });
    expect(symbol('dart/lib/counter.dart', 'Counter.increment')).toMatchObject({ kind: 'method' });
    expect(symbol('dart/lib/counter.dart', 'twice')).toMatchObject({ kind: 'function', signature: 'int twice(int x)' });
    expect(hasEdge('imports', 'module:dart/lib/counter.dart', 'module:dart/lib/src/util.dart')).toBe(true);
    expect(keys.has('package:flutter')).toBe(true);
  });

  it('indexes shell functions and sourced files', () => {
    expect(symbol('scripts/build.sh', 'build_all')).toMatchObject({ kind: 'function', docComment: 'Build everything in release mode.' });
    expect(hasEdge('imports', 'module:scripts/build.sh', 'module:scripts/lib.sh')).toBe(true);
    expect(hasEdge('calls', 'symbol:scripts/build.sh#build_all', 'symbol:scripts/lib.sh#log')).toBe(true);
  });

  it('indexes Slint components with their public interface and element usage', () => {
    expect(symbol('ui/app.slint', 'AppWindow')).toMatchObject({ kind: 'component', exported: true, signature: 'export component AppWindow inherits Window', docComment: 'The main window of the demo.' });
    expect(symbol('ui/app.slint', 'AppWindow.title')).toMatchObject({ kind: 'property', signature: 'in property <string> title' });
    expect(symbol('ui/app.slint', 'AppWindow.save-clicked')).toMatchObject({ kind: 'callback' });
    expect(symbol('ui/app.slint', 'AppWindow.reset')).toMatchObject({ kind: 'method' });
    expect(symbol('ui/app.slint', 'AppWindow.hidden-count')).toBeUndefined();
    expect(hasEdge('renders', 'symbol:ui/app.slint#AppWindow', 'symbol:ui/widgets/card.slint#Card')).toBe(true);
    expect(scan.index.edges.filter((e) => e.relation === 'renders')).toHaveLength(1);
    expect(observed).toContain('`ui/app.slint` imports `Card` from `ui/widgets/card.slint`.');
  });

  it('gives a module node to code in a language without a grammar and discloses it', () => {
    expect(keys.has('module:kt/Main.kt')).toBe(true);
    expect(scan.index.symbols.some((s) => s.path === 'kt/Main.kt')).toBe(false);
    expect(scan.coverage.limitations.some((l) => /Indexed as files only, without declarations: kotlin \(1\)/.test(l))).toBe(true);
  });
});
