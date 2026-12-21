import { recommendationChanges } from './recommendation-changes';

describe('recommendationChanges', () => {
  it('lists only the lines whose amount the server changed', () => {
    const notes = recommendationChanges(
      [
        { fertilizerType: 'NPS_B', recommendedQtl: 2.3 },
        { fertilizerType: 'UREA', recommendedQtl: 2.0 },
        { fertilizerType: 'DAP' }
      ],
      [
        { fertilizerType: 'NPS_B', recommendedQtl: 1.96 },
        { fertilizerType: 'UREA', recommendedQtl: 2.0 },
        { fertilizerType: 'DAP', recommendedQtl: 1.5 }
      ]
    );
    expect(notes).toEqual(['NPSB recommendation updated by the server: 2.3 → 1.96 qtl (soil and weather at the farm).']);
  });

  it('says nothing when the phone sent no estimate', () => {
    expect(recommendationChanges([{ fertilizerType: 'UREA' }], [{ fertilizerType: 'UREA', recommendedQtl: 3 }])).toEqual([]);
  });
});
