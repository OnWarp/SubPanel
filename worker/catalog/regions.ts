export const catalogRegions = ['jp', 'sg', 'us', 'tw', 'hk', 'eu', 'apac', 'other'] as const
export type CatalogRegion = typeof catalogRegions[number]

const informationName = /官网|官方网站|官方地址|剩余流量|已用流量|流量剩余|流量重置|流量查询|更新提醒|公告|通知|提示|周期|(?:流量|套餐|到期|订阅|有效期|余额|重置)[\s:：|｜]|套餐信息|到期时间|有效期限|更新订阅|订阅到期|\b(?:official site|remaining traffic|traffic left|traffic reset|subscription expir\w*|expires?|expiration|traffic|website|bandwidth|renewal|announcement|reminder|support|telegram|quota)\b/iu

const regions: [CatalogRegion, RegExp][] = [
  ['jp', /🇯🇵|日本|东京|東京|大阪|名古屋|札幌|福冈|福岡|\b(?:JP|JPN|Japan|Tokyo|Osaka|Nagoya|Sapporo|Fukuoka)\b/iu],
  ['sg', /🇸🇬|新加坡|狮城|獅城|\b(?:SG|SGP|Singapore)\b/iu],
  ['us', /🇺🇸|美国|美國|洛杉矶|洛杉磯|圣何塞|聖何塞|西雅图|西雅圖|纽约|紐約|旧金山|舊金山|芝加哥|达拉斯|達拉斯|\b(?:US|USA|United States|Los Angeles|San Jose|Seattle|New York|San Francisco|Chicago|Dallas|LAX|SJC)\b/iu],
  ['tw', /🇹🇼|台湾|台灣|臺灣|台北|臺北|高雄|\b(?:TW|TWN|Taiwan|Taipei|Kaohsiung)\b/iu],
  ['hk', /🇭🇰|香港|\b(?:HK|HKG|Hong[ -]?Kong)\b/iu],
  ['eu', /🇪🇺|🇬🇧|🇩🇪|🇫🇷|🇳🇱|🇮🇹|🇪🇸|🇨🇭|🇸🇪|🇫🇮|🇳🇴|🇵🇱|🇦🇹|🇮🇪|🇩🇰|🇵🇹|🇧🇪|🇨🇿|🇺🇦|🇹🇷|🇬🇷|🇭🇺|🇷🇴|🇧🇬|🇭🇷|🇷🇸|🇸🇰|🇸🇮|🇱🇹|🇱🇻|🇪🇪|🇮🇸|🇱🇺|🇲🇹|🇨🇾|🇲🇪|🇦🇱|🇲🇩|🇧🇾|欧洲|歐洲|英国|英國|伦敦|倫敦|德国|德國|法兰克福|法蘭克福|法国|法國|巴黎|荷兰|荷蘭|阿姆斯特丹|意大利|西班牙|瑞士|瑞典|芬兰|芬蘭|挪威|波兰|波蘭|奥地利|奧地利|爱尔兰|愛爾蘭|丹麦|丹麥|葡萄牙|比利时|比利時|捷克|布拉格|乌克兰|烏克蘭|土耳其|伊斯坦布尔|希腊|希臘|匈牙利|罗马尼亚|羅馬尼亞|保加利亚|保加利亞|克罗地亚|克羅地亞|塞尔维亚|塞爾維亞|斯洛伐克|斯洛文尼亚|斯洛文尼亞|立陶宛|拉脱维亚|拉脫維亞|爱沙尼亚|愛沙尼亞|冰岛|冰島|卢森堡|盧森堡|马耳他|馬耳他|塞浦路斯|黑山|阿尔巴尼亚|阿爾巴尼亞|摩尔多瓦|摩爾多瓦|白俄罗斯|白俄羅斯|\b(?:EU|UK|GB|DE|FR|NL|IT|ES|CH|SE|FI|NO|PL|AT|IE|DK|PT|BE|CZ|UA|TR|GR|HU|RO|BG|HR|RS|SK|SI|LT|LV|EE|IS|LU|MT|CY|ME|AL|MD|BY|Europe|London|Germany|Frankfurt|France|Paris|Netherlands|Amsterdam|United Kingdom|Switzerland|Sweden|Finland|Norway|Poland|Austria|Ireland|Denmark|Portugal|Belgium|Italy|Spain|Czechia|Czech Republic|Prague|Ukraine|Turkey|Istanbul|Greece|Hungary|Romania|Bulgaria|Croatia|Serbia|Slovakia|Slovenia|Lithuania|Latvia|Estonia|Iceland|Luxembourg|Malta|Cyprus|Montenegro|Albania|Moldova|Belarus)\b/iu],
  ['apac', /🇰🇷|🇦🇺|🇳🇿|🇮🇳|🇮🇩|🇲🇾|🇹🇭|🇻🇳|🇵🇭|🇲🇴|🇵🇰|🇰🇭|🇧🇩|🇱🇰|🇲🇲|🇳🇵|🇱🇦|🇧🇳|🇲🇳|🇧🇹|🇲🇻|韩国|韓國|首尔|首爾|澳洲|澳大利亚|澳大利亞|悉尼|新西兰|紐西蘭|印度|印尼|印度尼西亚|马来西亚|馬來西亞|泰国|泰國|越南|菲律宾|菲律賓|澳门|澳門|巴基斯坦|柬埔寨|孟加拉|斯里兰卡|斯里蘭卡|缅甸|緬甸|尼泊尔|尼泊爾|老挝|老撾|文莱|文萊|蒙古|不丹|马尔代夫|馬爾代夫|\b(?:APAC|KR|AU|NZ|IN|ID|MY|TH|VN|PH|MO|PK|KH|BD|LK|MM|NP|LA|BN|MN|BT|MV|Korea|Seoul|Australia|Sydney|New Zealand|India|Indonesia|Malaysia|Thailand|Vietnam|Philippines|Macau|Pakistan|Cambodia|Bangladesh|Sri Lanka|Myanmar|Burma|Nepal|Laos|Brunei|Mongolia|Bhutan|Maldives)\b/iu],
]

export function isInformationName(name: string): boolean {
  const text = name.normalize('NFKC').replaceAll('_', ' ').trim()
  return /https?:\/\//iu.test(text) || informationName.test(text) || /^(?:官网|流量|到期|套餐|订阅|有效期|余额|重置)$/u.test(text)
}

export function classifyCatalogName(name: string): CatalogRegion | undefined {
  // Treat underscores as separators, and ignore embedded country-code substrings.
  const text = name.normalize('NFKC').replaceAll('_', ' ').trim()
  if (isInformationName(text)) return undefined
  return regions.find(([, pattern]) => pattern.test(text))?.[0] ?? 'other'
}
