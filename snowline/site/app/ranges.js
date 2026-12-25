// Mountain range of each snow station, by name: boxes put the Absaroka stations east of Yellowstone in the Beartooths.
const STATION_RANGE = {
  'Gallatin': ['754:MT:SNTL', '578:MT:SNTL'],
  'Bridger': ['929:MT:SNTL', '365:MT:SNTL'],
  'Madison': ['328:MT:SNTL', '385:MT:SNTL', '590:MT:SNTL'],
  'Gravelly': ['813:MT:SNTL', '448:MT:SNTL', '753:MT:SNTL', '403:MT:SNTL'],
  'Tobacco Root': ['603:MT:SNTL', '916:MT:SNTL'],
  'Crazy': ['725:MT:SNTL', '700:MT:SNTL'],
  'Absaroka': ['670:MT:SNTL', '635:MT:SNTL', '1322:MT:SNTL', '363:MT:SNTL', '696:MT:SNTL', '1105:MT:SNTL',
    '806:WY:SNTL', '807:WY:SNTL', '472:WY:SNTL', '683:WY:SNTL', '875:WY:SNTL'],
  'Beartooth': ['326:WY:SNTL', '862:MT:SNTL', '480:MT:SNTL', '407:MT:SNTL', '981:MT:SNTL'],
  'Yellowstone': ['609:MT:SNTL', '924:MT:SNTL', '384:WY:SNTL'],
  'Henrys Lake': ['347:MT:SNTL', '860:ID:SNTL', '858:MT:SNTL', '546:ID:SNTL'],
  'Centennial': ['424:ID:SNTL', '568:MT:SNTL'],
  'Elkhorn': ['893:MT:SNTL', '722:MT:SNTL', '487:MT:SNTL'],
  'Big Belt': ['360:MT:SNTL', '690:MT:SNTL'],
  'Castle': ['1316:MT:SNTL'],
};
/** [[range, its stations]], in the table's order. Stations not listed go under Other. */
export function byRange(stations) {
  const of = new Map(Object.entries(STATION_RANGE).flatMap(([r, ids]) => ids.map(id => [id, r])));
  return [...Object.keys(STATION_RANGE), 'Other'].map(r => [r, stations.filter(s => (of.get(s.id) || 'Other') === r)]).filter(([, l]) => l.length);
}
