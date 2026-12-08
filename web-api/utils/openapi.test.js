const test = require("node:test");
const assert = require("node:assert");

const spec = require("../swagger");
const { filterValidators, shapeValidators } = require("./routePipeline");

const validatedFields = [...filterValidators(), ...shapeValidators()]
  .filter((stage) => stage.builder)
  .flatMap((chain) => chain.builder.build().fields);

const documentedNames = (operation) =>
  operation.parameters.map(({ $ref, name }) =>
    $ref ? spec.components.parameters[$ref.split("/").pop()].name : name,
  );

// Agents learn the search filters from /openapi.json alone.
for (const path of ["/pointQuery", "/pointQuery/inView"]) {
  test(`${path} documents every filter the pipeline accepts`, () => {
    assert.deepStrictEqual(
      new Set(documentedNames(spec.paths[path].get)),
      new Set(validatedFields),
    );
  });
}
