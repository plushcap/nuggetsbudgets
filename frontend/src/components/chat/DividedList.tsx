import React from 'react';
import { Flex } from '@radix-ui/themes';

/** A list whose rows (`li`) are parted by hairlines, inside a card. `ordered` where their order means something. */
const DividedList: React.FC<{ ordered?: boolean; children: React.ReactNode }> = ({ ordered = false, children }) => (
  <Flex asChild direction="column" m="0" p="0" className="list-none divide-y divide-[var(--hairline-soft)]">
    {ordered ? <ol>{children}</ol> : <ul>{children}</ul>}
  </Flex>
);

export default DividedList;
