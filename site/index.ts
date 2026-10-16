// The site part, compiled with the site (SHADE's @shadecms/astro fetches it from the CMS before every build): the
// booking block's component and its definition.
import Booking from './Booking.astro'
import { bookingBlock } from '../shared/block'

export const components = {
  'appointments.booking': Booking
}

export const blocks = [bookingBlock]
