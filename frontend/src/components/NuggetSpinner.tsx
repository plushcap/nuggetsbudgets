import React from 'react';
import { Box, Flex } from '@radix-ui/themes';
import markUrl from '../assets/nuggets-mark.svg';

interface NuggetSpinnerProps {
  size?: number;
  className?: string;
}

/**
 * The loading spinner: the Nuggets mark inside a turning gold ring. The ring's two golds are
 * the mark's own, the same in every theme, so they live in index.css (`nugget-spinner-ring`),
 * not here.
 */
const NuggetSpinner: React.FC<NuggetSpinnerProps> = ({ size = 40, className = '' }) => {
  return (
    <Flex display="inline-flex" position="relative" align="center" justify="center" className={className} style={{ width: size + 16, height: size + 16 }}>
      <Box position="absolute" inset="0" className="animate-spin nugget-spinner-ring" />
      <img src={markUrl} width={size} height={size} alt="" aria-hidden="true" draggable={false} className="select-none" />
    </Flex>
  );
};

export default NuggetSpinner;
