declare module 'addressparser' {
  export interface AddressParserEntry {
    name?: string;
    address?: string;
    group?: AddressParserEntry[];
  }

  export default function addressparser(
    input: string
  ): AddressParserEntry[];
}