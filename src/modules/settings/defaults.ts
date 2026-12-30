import { config } from '../../config.ts';
import type { LocalizedText } from '../../db/schema.ts';
import type { Settings } from './schema.ts';

const texts = (ka = '', en = '', ru = ''): LocalizedText => ({ ka, en, ru });

export const DEFAULT_SETTINGS: Settings = {
  support: { phone: '', email: '', hours: texts(), callNote: texts(), emailNote: texts() },
  faq: [
    {
      question: texts('რა საბუთები მჭირდება?', 'Which documents do I need?', 'Какие документы нужны?'),
      answer: texts(
        'პირადობა ან პასპორტი და მოქმედი მართვის მოწმობა.',
        'An ID card or passport and a valid driving licence.',
        'Удостоверение личности или паспорт и действующие водительские права.',
      ),
    },
    {
      question: texts('როგორ გავაგრძელო ქირაობა?', 'How do I extend my rental?', 'Как продлить аренду?'),
      answer: texts(
        'გახსენი „ჩემი მანქანა“ და დააჭირე „+1 დღე“-ს. თანხა ავტომატურად გადაითვლება.',
        'Open “My car” and tap “+1 day”. The amount updates automatically.',
        'Откройте «Моя машина» и нажмите «+1 день». Сумма пересчитается автоматически.',
      ),
    },
    {
      question: texts(
        'სად დავტენო ელექტრომანქანა?',
        'Where do I charge an electric car?',
        'Где зарядить электромобиль?',
      ),
      answer: texts(
        '„დამტენების“ რუკაზე ჩანს სადგურები, თავისუფალი კონექტორები და ლოდინის დრო.',
        'The charger map shows stations, free connectors and waiting time.',
        'На карте «Зарядки» видны станции, свободные разъёмы и время ожидания.',
      ),
    },
    {
      question: texts('რა ვქნა ავარიის დროს?', 'What do I do after an accident?', 'Что делать при аварии?'),
      answer: texts(
        'ჯერ დარეკე 112-ზე, შემდეგ დაგვიკავშირდი. მანქანა ადგილიდან არ დაძრა.',
        'Call 112 first, then contact us. Do not move the car.',
        'Сначала позвоните 112, затем свяжитесь с нами. Не перемещайте машину.',
      ),
    },
  ],
  pickupPoints: [
    {
      id: 'vake',
      name: texts('ვაკე', 'Vake', 'Ваке'),
      address: texts('ჭავჭავაძის გამზ., თბილისი', 'Chavchavadze Ave, Tbilisi', 'пр. Чавчавадзе, Тбилиси'),
      position: null,
    },
    {
      id: 'airport',
      name: texts('თბილისის აეროპორტი', 'Tbilisi Airport', 'Аэропорт Тбилиси'),
      address: texts('ჩამოსვლის დარბაზი', 'Arrivals hall', 'Зал прилёта'),
      position: null,
    },
    {
      id: 'batumi',
      name: texts('ბათუმი', 'Batumi', 'Батуми'),
      address: texts('ბულვართან', 'Near the Boulevard', 'Рядом с бульваром'),
      position: null,
    },
  ],
  extras: [
    {
      id: 'insurance',
      icon: 'shield-checkmark',
      name: texts('სრული დაზღვევა', 'Full insurance', 'Полная страховка'),
      note: texts(),
      pricePerDay: 25,
      active: true,
      needsAddress: false,
    },
    {
      id: 'childSeat',
      icon: 'happy',
      name: texts('ბავშვის სავარძელი', 'Child seat', 'Детское кресло'),
      note: texts(),
      pricePerDay: 10,
      active: true,
      needsAddress: false,
    },
    {
      id: 'delivery',
      icon: 'location',
      name: texts('მისამართზე მოყვანა', 'Delivery to address', 'Доставка по адресу'),
      note: texts(),
      pricePerDay: 5,
      active: true,
      needsAddress: true,
    },
  ],
  discounts: [
    { days: 7, percent: 10 },
    { days: 14, percent: 15 },
  ],
  booking: { maxDays: 365, startWithinDays: 365 },
  commissionPercent: config.COMMISSION_PERCENT,
  minWithdrawal: 1,
  carPrice: { min: 30, max: 5000 },
  renter: { minAge: 21, minExperience: 1 },
  categories: [{ id: 'premium', icon: 'diamond', name: texts('პრემიუმი', 'Premium', 'Премиум') }],
  features: [
    { id: 'fastCharge', name: texts('სწრაფი დატენვა', 'Fast charging', 'Быстрая зарядка') },
    { id: 'autopilot', name: texts('ავტოპილოტი', 'Autopilot', 'Автопилот') },
    { id: 'camera', name: texts('360° კამერა', '360° camera', 'Камера 360°') },
    { id: 'panorama', name: texts('პანორამული ჭერი', 'Panoramic roof', 'Панорамная крыша') },
    { id: 'heatedSeats', name: texts('გამათბობელი სავარძლები', 'Heated seats', 'Подогрев сидений') },
    { id: 'awd', name: texts('სრული ამძრავი', 'All-wheel drive', 'Полный привод') },
    { id: 'carplay', name: texts('Apple CarPlay', 'Apple CarPlay', 'Apple CarPlay') },
    { id: 'climate', name: texts('კლიმატ-კონტროლი', 'Climate control', 'Климат-контроль') },
  ],
  map: { latitude: 41.716, longitude: 44.79, city: texts('თბილისი', 'Tbilisi', 'Тбилиси') },
  fastChargerKw: 50,
  announcement: texts(),
  promo: {
    title: texts('გსურს მანქანის გაქირავება?', 'Want to rent out your car?', 'Хотите сдать машину?'),
    text: texts(
      'დაამატე მანქანა და მიიღე შემოსავალი',
      'Add your car and earn money',
      'Добавьте машину и зарабатывайте',
    ),
  },
  terms: texts(),
  privacy: texts(),
  rejectReasons: {
    cars: [
      texts('ფოტოები ბუნდოვანია', 'The photos are blurry', 'Фото нечёткие'),
      texts('ტექპასპორტი არ იკითხება', 'The registration is not readable', 'Техпаспорт не читается'),
      texts('ნომერი არ ემთხვევა', 'The plate does not match', 'Номер не совпадает'),
      texts('მფლობელი არ ემთხვევა', 'The owner does not match', 'Владелец не совпадает'),
    ],
    documents: [
      texts('ფოტო ბუნდოვანია', 'The photo is blurry', 'Фото нечёткое'),
      texts('საბუთი ბოლომდე არ ჩანს', 'The document is cut off', 'Документ виден не полностью'),
      texts('საბუთს ვადა გაუვიდა', 'The document has expired', 'Срок документа истёк'),
      texts('სახელი არ ემთხვევა', 'The name does not match', 'Имя не совпадает'),
    ],
  },
};
