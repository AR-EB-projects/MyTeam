import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync, mkdirSync, mkdtempSync, rmSync, copyFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = process.cwd();
const wrapper = path.join(root, "src/lib/externalDeliveryPolicy.server.ts");
const shared = path.join(root, "src/lib/externalDeliveryPolicy.mjs");
const cli = path.join(root, "scripts/report-iris-reconciliation.mjs");

function trackedCode() {
  return execFileSync("git", ["ls-files", "-z", "src", "scripts"], { encoding: "utf8" })
    .split("\0").filter(file => /\.(?:[cm]?js|[cm]?ts|tsx|jsx)$/.test(file) && !/\.test\./.test(file))
    .map(file => path.join(root, file));
}

function sourceCheck() {
  const config = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile);
  const options = ts.parseJsonConfigFileContent(config.config, ts.sys, root).options;
  const graph = new Map();
  const client = [];
  for (const file of trackedCode()) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    if (source.statements[0] && ts.isExpressionStatement(source.statements[0]) &&
        ts.isStringLiteral(source.statements[0].expression) && source.statements[0].expression.text === "use client") client.push(file);
    const imports = new Set();
    function visit(node) {
      let specifier;
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) specifier = node.moduleSpecifier;
      else if (ts.isExportDeclaration(node) && !node.isTypeOnly) specifier = node.moduleSpecifier;
      else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))) specifier = node.arguments[0];
      if (specifier && ts.isStringLiteral(specifier)) {
        const resolved = ts.resolveModuleName(specifier.text, file, options, ts.sys).resolvedModule?.resolvedFileName;
        if (resolved) imports.add(path.resolve(resolved));
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    if (imports.has(shared) && file !== wrapper && file !== cli) throw new Error(`Direct shared policy import: ${path.relative(root, file)}`);
    graph.set(file, imports);
  }

  for (const entry of client) {
    const visited = new Set();
    function trace(file) {
      if (file === shared || file === wrapper) throw new Error(`Client policy import: ${path.relative(root, entry)}`);
      if (visited.has(file)) return;
      visited.add(file);
      for (const dependency of graph.get(file) ?? []) trace(dependency);
    }
    trace(entry);
  }
  console.info(`Checked ${client.length} client entry modules and ${graph.size} tracked code files.`);
}

function bundleCheck(directory) {
  let checked = 0;
  let maps = 0;
  const markers = ["phase2b-server-marker", "phase2b-normal-build-marker-073", "brevo-email", "brevo-contacts", "notification-job", "externalDeliveryPolicy.mjs", "externalDeliveryPolicy.server.ts"];
  function scan(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(file);
      else if (/\.(?:js|map)$/.test(entry.name)) {
        if (entry.name.endsWith(".map")) maps++;
        else checked++;
        const source = readFileSync(file, "utf8");
        if (markers.some(marker => source.includes(marker))) throw new Error(`Policy marker in client bundle: ${path.relative(directory, file)}`);
      }
    }
  }
  scan(path.join(directory, "static"));
  if (!checked) throw new Error("No client bundles found.");
  console.info(`Checked ${checked} client scripts and ${maps} source maps.`);
}

function negativeCheck() {
  // Use copies of the production wrapper and Node module in a temporary Next.js app.
  // Its dependencies resolve from this project's installed node_modules.
  const fixture = mkdtempSync(path.join(root, ".phase2b-negative-"));
  try {
    mkdirSync(path.join(fixture, "app"));
    copyFileSync(wrapper, path.join(fixture, "externalDeliveryPolicy.server.ts"));
    copyFileSync(shared, path.join(fixture, "externalDeliveryPolicy.mjs"));
    writeFileSync(path.join(fixture, "app/layout.tsx"), "export default function Layout({children}: {children: React.ReactNode}) { return <html><body>{children}</body></html>; }\n");
    writeFileSync(path.join(fixture, "package.json"), JSON.stringify({ private: true, dependencies: { next: "16.1.6", react: "19.2.3", "react-dom": "19.2.3" } }));
    writeFileSync(path.join(fixture, "next.config.mjs"), `export default { turbopack: { root: ${JSON.stringify(root)} } };\n`);
    writeFileSync(path.join(fixture, "indirect.ts"), 'export { deliveryAllowed } from "./externalDeliveryPolicy.server";\n');
    for (const [label, module] of [["direct", "../externalDeliveryPolicy.server"], ["indirect", "../indirect"]]) {
      writeFileSync(path.join(fixture, "app/page.tsx"), `"use client";\nimport { deliveryAllowed } from "${module}";\nexport default function Page() { return <p>{String(deliveryAllowed("web-push"))}</p>; }\n`);
      const result = spawnSync(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "build", fixture], {
        cwd: fixture, encoding: "utf8", timeout: 180000, maxBuffer: 8 * 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          APP_ENV: "phase2b-server-marker",
          NEXT_TELEMETRY_DISABLED: "1",
          NODE_OPTIONS: `--import ${path.join(root, "scripts/ci/buildNetwork.mjs")}`,
        },
      });
      const output = result.stdout + result.stderr;
      if (result.status === 0 || !/server-only/.test(output) || !/Client Component/i.test(output) || /Unexpected external network attempt/.test(output)) {
        // The build output contains only synthetic fixture information.
        console.error(output.slice(-4000));
        throw new Error(`Expected a server-only client build failure (${label}).`);
      }
      console.info(`Negative ${label} client build failed at the server-only boundary.`);
      rmSync(path.join(fixture, ".next"), { recursive: true, force: true });
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

const [mode, directory] = process.argv.slice(2);
if (mode === "--source") sourceCheck();
else if (mode === "--build") bundleCheck(path.resolve(directory ?? ".next"));
else if (mode === "--negative") negativeCheck();
else throw new Error("Use --source, --build or --negative.");
