import ts from "typescript";

const root = `${import.meta.dir}/..`;
const configPath = `${root}/tsconfig.json`;
const readResult = ts.readConfigFile(configPath, ts.sys.readFile);
if (readResult.error !== undefined) {
  process.stderr.write(`${ts.flattenDiagnosticMessageText(readResult.error.messageText, "\n")}\n`);
  process.exit(1);
}

const parsed = ts.parseJsonConfigFileContent(readResult.config, ts.sys, root);
const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];

if (diagnostics.length === 0) {
  process.stdout.write(`typecheck: no diagnostics (${parsed.fileNames.length} files)\n`);
  process.exit(0);
}

const host: ts.FormatDiagnosticsHost = {
  getCanonicalFileName: (fileName) => fileName,
  getCurrentDirectory: () => root,
  getNewLine: () => "\n",
};
process.stderr.write(ts.formatDiagnosticsWithColorAndContext(diagnostics, host));
process.exit(1);
