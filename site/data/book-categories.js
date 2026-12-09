import { bookTopics } from './book-topics.js';
import { readerTopics } from './goodbooks-topics.js';
import { catalogTopics } from './catalog-topics.js';

const topicGroups = {
  'Literary Fiction': 'Fiction|Literary Fiction|Short Fiction|Literature',
  'Business & Management': 'Business|Business & Management|Startups|Leadership|Strategy|Innovation|Design Thinking|Marketing|Management|Entrepreneurship|Product|Founders|Operations|Crisis Management|Negotiation|Retail|Work|Sales|Advertising|Organizations|Organizational Design|Business History|Netflix|Apple|Nike|Partnerships|Customer Development|Customer Service|Workplace',
  'Economics & Finance': 'Economics|Finance & Investing|Finance|Investing|Risk|Capital Allocation|Financial History|Money|Markets|Venture Capital|Economic History|Private Equity|Public Finance|Personal Finance',
  'Computing & Technology': 'Machine Learning|AI|Technology|Software|Computing|Computer Science|Programming|Semiconductors|Data Science|Cybersecurity|Internet|Networks|Deep Learning|Information Theory|Data|Computing History',
  'Science & Mathematics': 'Physics|Science|Mathematics|Cosmology|Evolution|Biology|Neuroscience|Chemistry|Genetics|Astronomy|Biochemistry|Statistics|Astrobiology|Cognition|Exploration|Probability|Geology|History of Science',
  'Politics & Society': 'Policy|Society|Politics|Politics & Government|Regulation|Government|Justice|Sociology|Philanthropy|Social Science|Institutions|Race|Democracy|International Relations|Public Policy|Education|Journalism|Anthropology|Memetics',
  'Biography & Memoir': 'Memoir|Biography|Autobiography',
  'Religion & Spirituality': 'Religion|Religion & Spirituality|Spirituality|Buddhism|Theology',
  'Health & Medicine': 'Medicine|Medicine & Health|Global Health|Medical Devices|Health|Sleep',
  'Psychology & Self-Development': 'Psychology|Decision Making|Learning|Productivity|Career|Self Help|Psychology & Self Help|Self-Help|Personal Development|Relationships|Careers|Character|Parenting|Performance',
  'Arts & Culture': 'Art & Design|Film|Music|Design|Architecture|Creativity|Art|Photography',
  'History': 'History|China|Africa|India|World History|Military History',
  'Philosophy': 'Philosophy|Ethics|Philosophy of Science',
  'Language & Writing': 'Communication|Writing|Language|Linguistics',
  'Food & Cooking': 'Food|Food Science|Food & Cooking|Food Systems',
  'Sports & Games': 'Chess|Poker|Sports|Games',
  'Environment & Nature': 'Energy|Climate|Environment|Nature',
  'Science Fiction & Fantasy': 'Science Fiction|Fantasy|Mythology',
  'Engineering': 'Engineering|Infrastructure',
  'Comics & Graphic Novels': 'Comics',
  'Law': 'Law',
  'Poetry & Drama': 'Poetry|Drama',
  'General Nonfiction': 'General Nonfiction|Essays|Travel & Geography|Humor|Philanthropy|Society|Health & Wellness',
};
const broadTopic = new Map(Object.entries(topicGroups).flatMap(([group, topics]) =>
  topics.split('|').map(topic => [topic, group])));

// The title is stronger evidence than a keyword in a long jacket description.
const titleTopics = [
  ['Children & Young Adult', /\b(?:board book|picture book|graphic novel for kids|young adult novel)\b/i],
  ['Comics & Graphic Novels', /\b(?:graphic novel|comic book|manga)\b/i],
  ['Biography & Memoir', /\b(?:a memoir|an autobiography|an authorized biography|an unauthori[sz]ed biography|a biography|the biography)\b/i],
  ['Poetry & Drama', /\b(?:poems|selected poetry|collected verse|selected plays|complete plays|a play in)\b/i],
  ['Literary Fiction', /(?:[:,]\s*|\s+[-—–]\s+)(?:a novel|novella|short stories)(?:\s|$|[.:])/i],
  ['Computing & Technology', /\b(?:comput(?:er|ing)|programming|machine learning|artificial intelligence|deep learning|neural networks?|language models?|software|database|cybersecurity|unix|cloud computing|data structures|data science|javascript|blockchain)\b/i],
  ['Food & Cooking', /\b(?:cookbook|recipes?|baking|culinary|wine making|cuisines?|sourdough|cookery)\b/i],
  ['Economics & Finance', /\b(?:economics|macroeconomic|microeconomic|stock market|investing|investment|venture capital|wall street|accounting|interest rates|central bank|monetary policy|financial markets|personal finance)\b/i],
  ['Business & Management', /\b(?:marketing|entrepreneurship|entrepreneurs?|startups?|management|salesmanship|advertising|organizational|business school|business strategy|brand building|strategic management|leadership)\b/i],
  ['Health & Medicine', /\b(?:medicine|medical|cancer|diabetes|therapy|therapeutics|clinical|diagnosis|public health|dementia|healthcare|mental illness|health care|psychiatry|anatomy|disease)\b/i],
  ['Science & Mathematics', /\b(?:quantum|biology|neuroscience|astronomy|physics|cosmology|chemistry|mathematics|geometry|statistics|calculus|genetics|genomes?|evolutionary biology|paleontology|anthropology|astrophysics|geology|mycology|fungal|science of)\b/i],
  ['Environment & Nature', /\b(?:climate change|global warming|forests|wilderness|environmental|conservation|biodiversity|birding|ecology|natural world)\b/i],
  ['Politics & Society', /\b(?:democracy|government|capitalism|socialism|republican(?:ism)?|politics|political|totalitarianism|sociology|public policy|feminism|racism|civil rights|elections|colonialism)\b/i],
  ['History', /\b(?:history of|world history|civilizations?|middle ages|imperial rome|world war|civil war|war of independence|revolutionary war|american revolution|holocaust|ancient (?:greece|rome|world|egypt)|military history)\b/i],
  ['Law', /\b(?:constitution|constitutional law|criminal law|supreme court|jurisprudence|legal theory)\b/i],
  ['Religion & Spirituality', /\b(?:christianity|judaism|islam|hinduism|buddhis[mt]|spiritual(?:ity)?|theology|bible|quran|torah|religion|religious|buddha|jesus christ|gospel|church history|zen meditation)\b/i],
  ['Philosophy', /\b(?:philosoph(?:y|ical)|ethics|epistemology|metaphysics|moral philosophy|stoicism|existentialism|phenomenology)\b/i],
  ['Psychology & Self-Development', /\b(?:psychology|self-help|self-improvement|mindfulness|emotional intelligence|personal growth|productivity|time management|decision.making|self-esteem|happiness|relationships|parenting|self-care|anxiety|motivation)\b/i],
  ['Sports & Games', /\b(?:chess|basketball|soccer|football|baseball|cricket|olympics|tennis|golf|poker|athletes?|athletics|bodybuilding)\b/i],
  ['Language & Writing', /\b(?:writing|linguistics|grammar|learn (?:english|french|spanish|japanese|chinese)|translation|language learning|storytelling|punctuation)\b/i],
  ['Arts & Culture', /\b(?:cinema|photography|filmmaking|film making|art history|art of painting|modern art|architecture|graphic design|rock music|music theory|musicians?|opera|museum|jazz|interior design|typography|guitar|piano)\b/i],
  ['Engineering', /\b(?:engineering|thermodynamics|robotics|mechanical design|electrical circuits|manufacturing|power systems)\b/i],
  ['Travel & Geography', /\b(?:travel guide|geography|atlas of|guide to hiking|travel memoir|journey around the world)\b/i],
];
const formatTopics = [
  ['Children & Young Adult', /\b(?:picture book|board book|middle.grade (?:book|novel|fantasy)|young adult (?:novel|fantasy)|bedtime story|read.aloud|book for (?:kids|toddlers|children))\b/i],
  ['Comics & Graphic Novels', /\b(?:graphic novel|comic book|manga series|graphic memoir|comic strips)\b/i],
  ['Biography & Memoir', /\b(?:is (?:an?|the) (?:\w+ ){0,3}(?:biography|autobiography|memoir)|in this (?:\w+ ){0,2}(?:memoir|biography)|memoir by|biography of)\b/i],
  ['Poetry & Drama', /\b(?:collection of (?:\w+ ){0,2}poems|sonnets|verse collection|poetry collection|a play by|theatrical play)\b/i],
  ['Science Fiction & Fantasy', /\b(?:science fiction|sci.fi|fantasy (?:novel|series|trilogy|saga|world)|space opera|speculative fiction|dystopian novel|alternate history novel)\b/i],
  ['Mystery & Thriller', /\b(?:(?:crime|detective|mystery) (?:novel|fiction|series)|(?:psychological|suspense|espionage|legal|gripping|action) thriller|whodunit)\b/i],
  ['Romance', /\b(?:romance (?:novel|series|fiction)|romantic comedy|regency romance|historical romance|contemporary romance)\b/i],
  ['Literary Fiction', /\b(?:historical fiction|(?:debut|historical|literary|postmodern|epistolary|satirical|gothic) novel|novel (?:by|about|follows|tells|explores)|is (?:an?|the) (?:\w+ ){0,2}novel|collection of (?:\w+ ){0,2}short stories|in this novel)\b/i],
];

export function categoryForBook(book) {
  const curated = book.category || (Object.hasOwn(bookTopics, book.key) ? bookTopics[book.key] : '');
  if (curated) return broadTopic.get(curated) || curated;
  if (Object.hasOwn(readerTopics, book.key)) return readerTopics[book.key];
  if (Object.hasOwn(catalogTopics, book.key)) return catalogTopics[book.key];

  const title = book.title || '';
  const subtitle = title.match(/[:—]\s*(.+)$/)?.[1] || '';
  const description = (book.d || '').slice(0, 650);
  const format = formatTopics.find(([, pattern]) => pattern.test(subtitle) || pattern.test(description));
  if (format) return format[0];

  const titleTopic = titleTopics.find(([, pattern]) => pattern.test(title));
  if (titleTopic) return titleTopic[0];

  const descriptionTopic = titleTopics.find(([, pattern]) => pattern.test(description.slice(0, 270)));
  return descriptionTopic?.[0] || 'Other & Unclassified';
}
