import React from 'react';
import { Box, Text } from '@radix-ui/themes';
import { ResponsiveSankey } from '@nivo/sankey';
import { useChartTheme } from '../../hooks/useChartTheme';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { ChartTooltipBox } from './TrendChart';

/** A block of the diagram. */
export interface FlowNode {
  id: string;
  /** What the block is. Not `label`: nivo computes a node's `label` from the `label` accessor. */
  name: string;
  /** The block's fill: a chart colour (useChartTheme), or the colour a tag was given. */
  nodeColor: string;
}

/** A band between two blocks. With `startColor` and `endColor` it is that colour; without, it shades from its source's to its target's. */
export interface FlowLink {
  source: string;
  target: string;
  value: number;
  startColor?: string;
  endColor?: string;
}

interface FlowDiagramProps {
  nodes: readonly FlowNode[];
  links: readonly FlowLink[];
  /** The diagram's height in px. */
  height: number;
  /**
   * The widest the diagram gets, in px, centred in its card: a flow of a few blocks reads badly
   * stretched across a desktop. Without one it fills the card, set in from its sides from `sm`
   * so a tooltip over an outer block has room (the card clips what leaves it).
   */
  maxWidth?: number;
  /** A block was clicked: its id. */
  onNodeClick?: (id: string) => void;
}

/** A figure in bold over what it is: the tooltip of a block or a band. */
const FlowTooltip: React.FC<{ label: string; amount: number }> = ({ label, amount }) => (
  <ChartTooltipBox>
    <Text as="div" size="2" weight="bold" className="whitespace-nowrap tabular-nums">
      {ledgerMoney(amount)}
    </Text>
    <Text as="div" color="gray" className="note-text whitespace-nowrap">
      {label}
    </Text>
  </ChartTooltipBox>
);

/**
 * A flow diagram as the design draws one: 16px blocks with their names beside them inside the
 * diagram, and bands between them at a little over half strength. A click on a block reports
 * it (the report drills into it).
 */
const FlowDiagram: React.FC<FlowDiagramProps> = ({ nodes, links, height, maxWidth, onNodeClick }) => {
  const chart = useChartTheme();
  return (
    <Box
      height={`${height}px`}
      mx="auto"
      {...(maxWidth ? { maxWidth: `${maxWidth}px` } : { px: { initial: '0', sm: '9' } })}
      className={onNodeClick ? '[&_rect]:cursor-pointer' : undefined}
    >
      <ResponsiveSankey<FlowNode, FlowLink>
        data={{ nodes, links: links }}
        margin={{ top: 8, right: 4, bottom: 8, left: 4 }}
        align="justify"
        layout="horizontal"
        // 'auto' minimizes link crossings algorithmically.
        sort="auto"
        colors={(node) => node.nodeColor || chart.axis}
        nodeOpacity={1}
        nodeHoverOthersOpacity={0.5}
        nodeThickness={16}
        nodeSpacing={12}
        nodeBorderWidth={0}
        nodeBorderRadius={0}
        linkOpacity={0.55}
        linkHoverOthersOpacity={0.2}
        linkContract={0}
        // nivo's default, multiply, turns a band nearly black on the dark theme's navy card.
        linkBlendMode="normal"
        enableLinkGradient
        labelPosition="inside"
        labelOrientation="horizontal"
        labelPadding={8}
        labelTextColor={chart.textStrong}
        label={(node) => node.name || node.id}
        valueFormat={(value) => ledgerMoney(value)}
        nodeTooltip={({ node }) => <FlowTooltip label={node.name} amount={node.value} />}
        linkTooltip={({ link }) => (
          <FlowTooltip label={`${link.source.name} → ${link.target.name}`} amount={link.value} />
        )}
        theme={chart.nivo}
        onClick={(datum) => {
          // A block or a band; only a block has an id.
          if ('id' in datum && onNodeClick) onNodeClick(datum.id);
        }}
      />
    </Box>
  );
};

export default FlowDiagram;
