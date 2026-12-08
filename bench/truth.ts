// Hand-transcribed ground truth for the sample photos (samples/ is gitignored).
// No membership, card or invoice numbers. Each line sum was checked against the printed total.

export type TruthLine = [kind: 'item' | 'coupon' | 'void', sku: string, description: string, qty: number, unit: number, amount: number];
export type TruthReceipt = {
  section: 'main' | 'food_court' | 'pharmacy';
  date: string | null; // YYYY-MM-DD
  total: number;
  couponCount: number | null; // 折價券數量, when printed
  lines: TruthLine[];
};

const costco1: TruthLine[] = [
  ['item', '163415', 'WINIX 除濕機17L', 1, 13899, 13899],
  ['coupon', '164634', '#163415回饋金', 1, 2800, -2800],
  ['item', '83175', '可樂ZERO 32入', 1, 419, 419],
  ['item', '1990040', 'HURLEY男長褲', 1, 599, 599],
  ['coupon', '165112', 'COUPON FOR 1990040', 1, 120, -120],
  ['item', '153418', '青花椒香麻拌麵', 1, 299, 299],
  ['item', '599369', '科克蘭希臘式優格', 1, 499, 499],
  ['item', '149878', '蜂蜜椰香燕麥片', 1, 349, 349],
  ['item', '149878', '蜂蜜椰香燕麥片', 1, 349, 349],
  ['item', '156308', '黑麥酸麵包', 1, 299, 299],
  ['item', '160877', 'H.D.濃醇雙享雪酥', 1, 799, 799],
  ['void', '160877', 'H.D.濃醇雙享雪酥', 1, 799, -799],
  ['item', '132566', '義美厚豆奶', 1, 149, 149],
  ['item', '85829', '產銷履歷菠菜600G', 1, 79, 79],
  ['item', '138420', '松露菌菇雞胸肉', 1, 365, 365],
  ['coupon', '76136', 'COUPON FOR #138420', 1, 76, -76],
  ['item', '1297419', '摩佐羅拉乾酪點心', 1, 489, 489],
  ['item', '118583', '台灣去骨清雞腿真', 1, 509, 509],
  ['item', '34463', '高山嫩豆苗400G', 1, 129, 129],
  ['item', '7777000', 'KS帶尾特大生蝦仁', 1, 475, 475],
  ['item', '123345', '履歷櫛瓜1公斤', 1, 165, 165],
  ['item', '357554', '祕魯藍莓', 1, 249, 249],
];

export const truth: Record<string, TruthReceipt[]> = {
  'costco-1.jpg': [{ section: 'main', date: null, total: 16325, couponCount: null, lines: costco1 }],
  // The same receipt again, whole (date and coupon count in view) and in parts, from three iPhones.
  'costco-1-full': [{ section: 'main', date: '2026-12-01', total: 16325, couponCount: 3, lines: costco1 }],
  // Two receipts in one photo: main (left) and food court (right).
  'r2.jpg': [
    {
      section: 'main', date: '2026-07-08', total: 4941, couponCount: 4,
      lines: [
        ['item', '183928', '舒潔抽取式衛生紙', 1, 419, 419],
        ['coupon', '85945', '舒潔三層折價券', 1, 84, -84],
        ['item', '139289', '五月花抽取式廚紙', 1, 419, 419],
        ['coupon', '8213', '五月花抽廚折價', 1, 84, -84],
        ['item', '157405', 'DON SIMON柳橙汁', 1, 599, 599],
        ['item', '79731', '珍珍燻烤魷魚絲', 1, 349, 349],
        ['coupon', '105937', '#79731回饋金', 1, 70, -70],
        ['item', '158440', 'MOCCONA膠囊組', 1, 689, 689],
        ['item', '139643', 'CAFFITALY膠囊組', 1, 1099, 1099],
        ['item', '68677', '迷你貝比貝爾乾酪', 1, 499, 499],
        ['item', '434369', '蘿蔓生菜沙拉', 1, 259, 259],
        ['item', '309814', '糯米椒', 1, 129, 129],
        ['item', '875831', '華盛頓櫻桃907G', 1, 399, 399],
        ['item', '136652', '匠拌麵鵝油金蔥', 1, 399, 399],
        ['coupon', '354', 'IRC #136652', 1, 80, -80],
      ],
    },
    {
      section: 'food_court', date: '2026-07-08', total: 297, couponCount: null,
      lines: [['item', '179556', '牛肉捲', 3, 99, 297]],
    },
  ],
  'r3.jpg': [
    {
      section: 'pharmacy', date: '2026-09-07', total: 1858, couponCount: 2,
      lines: [
        ['item', '998437', '優識立葉黃素130', 1, 979, 979],
        ['coupon', '70945', '優識立回饋金', 1, 200, -200],
        ['item', '240666', 'SR魚油', 1, 1349, 1349],
        ['coupon', '9676', '魚油回饋金', 1, 270, -270],
      ],
    },
  ],
  'r4.jpg': [
    {
      section: 'food_court', date: '2026-09-07', total: 416, couponCount: null,
      lines: [
        ['item', '133616', '豬肉熱狗&汽水', 1, 50, 50],
        ['item', '179556', '牛肉捲', 1, 99, 99],
        ['item', '668880', '蛤蠣濃湯', 2, 69, 138],
        ['item', '200703', '川味鮮蝦雞絲冷麵', 1, 129, 129],
      ],
    },
  ],
  'r5.jpg': [
    {
      section: 'main', date: '2026-09-07', total: 3971, couponCount: 4,
      lines: [
        ['item', '383333', '美國無籽綠葡萄', 1, 329, 329],
        ['item', '1948682', '露得清檀香沐浴露', 1, 529, 529],
        ['item', '156129', 'AVEENO嬰兒洗沐露', 1, 769, 769],
        ['coupon', '161288', 'BABYWASH回饋金', 1, 154, -154],
        ['item', '244397', '產銷履歷甜蔥', 1, 199, 199],
        ['item', '921279', 'ZIPLOC GALLON FREE', 1, 589, 589],
        ['item', '144872', 'KOTEX量多加強', 1, 375, 375],
        ['coupon', '151652', 'BD棉類回饋金', 1, 80, -80],
        ['item', '118120', 'KOTEX 棉條一般型', 1, 329, 329],
        ['coupon', '40799', '衛生棉回饋金', 1, 90, -90],
        ['item', '97672', 'VDS活力胡蘿蔔2KG', 1, 109, 109],
        ['item', '68677', '迷你貝比貝爾乾酪', 1, 499, 499],
        ['item', '434369', '蘿蔓生菜沙拉', 1, 259, 259],
        ['item', '154044', '宗家府特選泡菜', 1, 389, 389],
        ['coupon', '94153', 'COUPON FOR #154044', 1, 80, -80],
      ],
    },
  ],
  'r6.jpg': [
    {
      section: 'main', date: '2026-09-15', total: 5851, couponCount: 2,
      lines: [
        ['item', '162845', 'MELANO CC面膜', 1, 479, 479],
        ['coupon', '163149', '臉部保養回饋金', 1, 100, -100],
        ['item', '160085', '羅技人體工學滑鼠', 1, 1799, 1799],
        ['item', '577908', '好菇道有機綜合菇', 1, 205, 205],
        ['coupon', '85716', 'COUPON FOR #577908', 1, 45, -45],
        ['item', '323742', '有機水蓮', 1, 115, 115],
        ['item', '123345', '履歷櫛瓜1公斤', 1, 185, 185],
        ['item', '209814', '產履彩色水果甜椒', 1, 215, 215],
        ['item', '921389', 'ZIPLOC QUART BAG', 1, 529, 529],
        ['item', '126902', '義美全脂鮮奶2LX2', 1, 269, 269],
        ['item', '605134', 'ASC新鮮鮭魚切片', 1, 768, 768],
        ['item', '118583', '台灣去骨清雞腿真', 1, 642, 642],
        ['item', '167247', '台灣豬梅花火鍋片', 1, 611, 611],
        ['item', '162446', '亞細亞智利藍莓', 1, 179, 179],
      ],
    },
  ],
  'r7.jpg': [
    {
      section: 'main', date: '2026-10-07', total: 3798, couponCount: 2,
      lines: [
        ['item', '47530', '台灣松阪豬肉', 1, 1211, 1211],
        ['item', '157405', 'DON SIMON柳橙汁', 1, 447, 447],
        ['item', '98772', '有機杏鮑菇', 1, 155, 155],
        ['item', '95279', '有機小白菜', 1, 59, 59],
        ['item', '97159', '有機小松菜', 1, 59, 59],
        ['item', '41033', '日本山藥950G', 1, 279, 279],
        ['item', '151185', '卜蜂唐揚炸雞', 1, 435, 435],
        ['item', '68677', '迷你貝比貝爾乾酪', 1, 499, 499],
        ['coupon', '100310', '笑牛迷你乾酪', 1, 100, -100],
        ['item', '162183', '石安動福蛋L 20CT', 1, 225, 225],
        ['item', '383333', '美國無籽綠葡萄', 1, 290, 290],
        ['item', '1022330', '超能量電池AAA20', 1, 319, 319],
        ['coupon', '444', 'COUPON FOR#1022330', 1, 80, -80],
      ],
    },
  ],
  'r8.jpg': [
    {
      section: 'food_court', date: '2026-10-07', total: 278, couponCount: null,
      lines: [
        ['item', '133616', '豬肉熱狗&汽水', 2, 50, 100],
        ['item', '179556', '牛肉捲', 1, 99, 99],
        ['item', '333010', '蜜香風味炸雞翅', 1, 79, 79],
      ],
    },
  ],
};
