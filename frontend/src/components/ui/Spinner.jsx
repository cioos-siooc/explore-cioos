import * as React from "react";

import { MESH, NODES } from "./spinnerMark.js";
import "./spinnerStyles.css";

// Below ~20px the mesh's sixty-odd facets render as mush, so the small sizes
// get a three-dot row instead: same pulse, still legible inside a count pill.
const SIMPLIFIED = ["xs", "sm"];

export default function Spinner({
  className = "",
  size = "md",
  role = "status",
}) {
  const classes = ["cioosSpinner", `cioosSpinner-${size}`, className]
    .filter(Boolean)
    .join(" ");

  return (
    <span className={classes} role={role}>
      {SIMPLIFIED.includes(size) ? (
        <svg className="cioosSpinnerMark" viewBox="0 0 24 8" aria-hidden="true">
          {[4, 12, 20].map((cx, index) => (
            <circle
              key={cx}
              className="cioosSpinnerNode"
              cx={cx}
              cy="4"
              r="3"
              style={{ "--cioos-node-delay": `${index * 0.16}s` }}
            />
          ))}
        </svg>
      ) : (
        <svg
          className="cioosSpinnerMark"
          viewBox="0 0 92.48 94.76"
          aria-hidden="true"
        >
          <path className="cioosSpinnerMesh" d={MESH} />
          {NODES.map(({ d, delay }) => (
            <path
              key={delay}
              className="cioosSpinnerNode"
              d={d}
              style={{ "--cioos-node-delay": delay }}
            />
          ))}
        </svg>
      )}
    </span>
  );
}
