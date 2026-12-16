import React from 'react';
import NumberFlow from '@number-flow/react';

export default function LivePrice({ value }) {
  return (
    <span dir="ltr" className="inline-block tabular-nums">
      <NumberFlow locales="en-US" prefix={"\u20aa"} value={Number(value || 0)} />
    </span>
  );
}
