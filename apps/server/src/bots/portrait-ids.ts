// Translate saved selections from before the portrait files were renamed.
const legacyPortraitIds: Readonly<Record<string,string>> = {
  'investor-ackman':'portrait-bennett',
  'investor-asness':'portrait-ashford',
  'investor-baruch':'portrait-brooks',
  'investor-black':'portrait-ridley',
  'investor-bogle':'portrait-clark',
  'investor-buffett':'portrait-langley',
  'investor-dalio':'portrait-foster',
  'investor-dodd':'portrait-whitmore',
  'investor-duan-yongping':'portrait-morgan',
  'investor-fama':'portrait-harper',
  'investor-feng-liu':'portrait-green',
  'investor-graham':'portrait-blair',
  'investor-jones':'portrait-woodward',
  'investor-klarman':'portrait-russell',
  'investor-livermore':'portrait-thornton',
  'investor-marks':'portrait-mason',
  'investor-mobius':'portrait-beaumont',
  'investor-munger':'portrait-hawthorn',
  'investor-neuberger':'portrait-weston',
  'investor-qiu-guolu':'portrait-barclay',
  'investor-rogers':'portrait-hartley',
  'investor-shiller':'portrait-sutton',
  'investor-siegel':'portrait-spencer',
  'investor-simons':'portrait-winslow',
  'investor-simons-hqr':'portrait-cartwright',
  'investor-taleb':'portrait-blackwood',
  'investor-wood':'portrait-rosewell',
  'investor-xu':'portrait-white',
};

export function canonicalPortraitId(id:string):string {
  return Object.hasOwn(legacyPortraitIds,id) ? legacyPortraitIds[id]! : id;
}
